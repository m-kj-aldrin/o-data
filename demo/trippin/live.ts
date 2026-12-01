import { OdataClient, type ODataFailure } from "@mkja/o-data";
import { schema as trippinSchema } from "./generated-o-data-schema.js";

const TRIPPIN_ROOT = "https://services.odata.org/V4/TripPinServiceRW/";
const DEBUG = process.env.DEBUG === "1";

interface WireTrace {
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  requestBody: string;
  status?: number;
  statusText?: string;
  responseHeaders?: Record<string, string>;
  responseBody?: string;
}

const traceState: { last?: WireTrace } = {};

function getLastTrace(): WireTrace | undefined {
  return traceState.last;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function formatFailure(res: ODataFailure): string {
  return `HTTP ${res.status} ${res.statusText}: ${res.error.message}${
    res.error.code ? ` [${res.error.code}]` : ""
  }`;
}

async function acquireSessionBaseUrl(): Promise<string> {
  const initial = await fetch(TRIPPIN_ROOT, {
    redirect: "manual",
    headers: { Accept: "application/json" },
  });

  if (initial.status >= 300 && initial.status < 400) {
    const location = initial.headers.get("location");
    if (location) {
      const resolved = new URL(location, TRIPPIN_ROOT).toString();
      if (resolved.includes("(S(")) {
        return resolved.endsWith("/") ? resolved : `${resolved}/`;
      }
    }
  }

  const followed = await fetch(TRIPPIN_ROOT, {
    redirect: "follow",
    headers: { Accept: "application/json" },
  });
  if (!followed.ok) {
    throw new Error(`Failed to reach TripPin root: HTTP ${followed.status}`);
  }
  const url = followed.url;
  assert(
    url.includes("(S("),
    `Expected session-scoped TripPin URL containing "(S(", got: ${url}`,
  );
  return url.endsWith("/") ? url : `${url}/`;
}

async function tracedTransport(request: Request): Promise<Response> {
  const requestBody =
    request.method !== "GET" && request.method !== "HEAD"
      ? await request.clone().text()
      : "";
  const requestHeaders: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    requestHeaders[key] = value;
  });

  const trace: WireTrace = {
    method: request.method,
    url: request.url,
    requestHeaders,
    requestBody,
  };
  traceState.last = trace;

  if (DEBUG) {
    console.log(`\n>>> ${trace.method} ${trace.url}`);
    console.log("    Headers:", JSON.stringify(requestHeaders));
    if (requestBody) {
      console.log("    Body:\n" + requestBody);
    }
  }

  const response = await fetch(request);
  const responseClone = response.clone();
  const responseBody = await responseClone.text().catch(() => "");
  const responseHeaders: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    responseHeaders[key] = value;
  });

  trace.status = response.status;
  trace.statusText = response.statusText;
  trace.responseHeaders = responseHeaders;
  trace.responseBody = responseBody;

  if (DEBUG) {
    console.log(`<<< ${response.status} ${response.statusText}`);
    if (responseBody) {
      const preview =
        responseBody.length > 1500
          ? `${responseBody.slice(0, 1500)}... [truncated ${responseBody.length} chars]`
          : responseBody;
      console.log("    Response:\n" + preview);
    }
  }

  return response;
}

interface TestResult {
  name: string;
  passed: boolean;
  durationMs: number;
  detail: string;
  trace?: WireTrace;
}

const results: TestResult[] = [];

async function runTest(name: string, fn: () => Promise<string | void>): Promise<void> {
  const start = performance.now();
  traceState.last = undefined;
  try {
    const note = await fn();
    const durationMs = Math.round(performance.now() - start);
    results.push({
      name,
      passed: true,
      durationMs,
      detail: note ?? "ok",
    });
    console.log(`[PASS] ${name} (${durationMs}ms)${note ? ` — ${note}` : ""}`);
  } catch (err) {
    const durationMs = Math.round(performance.now() - start);
    const message = err instanceof Error ? err.message : String(err);
    const capturedTrace = getLastTrace();
    results.push({
      name,
      passed: false,
      durationMs,
      detail: message,
      ...(capturedTrace ? { trace: { ...capturedTrace } } : {}),
    });
    console.error(`[FAIL] ${name} (${durationMs}ms) — ${message}`);
    if (capturedTrace) {
      console.error(`       Last request: ${capturedTrace.method} ${capturedTrace.url}`);
      if (capturedTrace.requestBody) {
        console.error(`       Request body: ${capturedTrace.requestBody}`);
      }
      if (capturedTrace.status !== undefined) {
        console.error(
          `       Last response: HTTP ${capturedTrace.status} ${capturedTrace.statusText ?? ""}`,
        );
      }
      if (capturedTrace.responseBody) {
        console.error(`       Response body: ${capturedTrace.responseBody.slice(0, 800)}`);
      }
    }
  }
}

async function main(): Promise<void> {
  console.log("Acquiring isolated TripPinServiceRW session...");
  const sessionBaseUrl = await acquireSessionBaseUrl();
  console.log(`Session Base URL: ${sessionBaseUrl}\n`);

  const client = new OdataClient(trippinSchema, {
    baseUrl: sessionBaseUrl,
    // ODataWCFService ($batch reader) has no base URI configured, so inner batch parts require absolute URIs.
    dialect: { preset: "odata-4.0", batchPathMode: "absolute" },
    transport: tracedTransport,
  });

  // Ensure clean baseline before starting
  const initialReset = await client.action("ResetDataSource");
  assert(initialReset.ok, initialReset.ok ? "" : formatFailure(initialReset));

  // 1. Collection query ($select, $orderby, $top, $skip, $count)
  await runTest("1. Collection query ($select, $orderby, $top, $skip, $count)", async () => {
    const res = await client.entitysets("People").query({
      select: ["UserName", "FirstName", "LastName", "Gender"],
      orderby: ["UserName", "asc"],
      top: 5,
      skip: 1,
      count: true,
    });
    assert(res.ok, res.ok ? "" : formatFailure(res));
    assert(res.data.length === 5, `Expected 5 People, got ${res.data.length}`);
    // Note: TripPinServiceRW computes @odata.count after applying $top/$skip.
    assert(
      typeof res.meta.count === "number" && res.meta.count >= res.data.length,
      `Expected numeric meta.count >= ${res.data.length}, got ${String(res.meta.count)}`,
    );
    for (const item of res.data) {
      for (const key of Object.keys(item)) {
        assert(!key.startsWith("@odata."), `Annotation leaked onto item: ${key}`);
      }
    }

    const totalCountRes = await client.entitysets("People").query({
      select: ["UserName"],
      count: true,
    });
    assert(totalCountRes.ok, totalCountRes.ok ? "" : formatFailure(totalCountRes));
    assert(
      totalCountRes.meta.count === 20,
      `Expected total People count === 20 without $top, got ${String(totalCountRes.meta.count)}`,
    );

    return `${res.data.length} items (paged count=${res.meta.count}), full count=${totalCountRes.meta.count}`;
  });

  // 2. Typed $filter DSL (enum, string, logical and/not, any lambda)
  await runTest("2. Typed $filter DSL (enum, string, logical, any lambda)", async () => {
    const femaleA = await client.entitysets("People").query({
      select: ["UserName", "FirstName", "Gender"],
      filter: (f) =>
        f.and(
          f.eq("Gender", "Female"),
          f.startswith("FirstName", "A"),
        ),
    });
    assert(femaleA.ok, femaleA.ok ? "" : formatFailure(femaleA));
    assert(femaleA.data.length >= 1, "Expected at least 1 Female Person starting with A");
    for (const p of femaleA.data) {
      assert(p.Gender === "Female", `Expected Female, got ${String(p.Gender)}`);
      assert(p.FirstName.startsWith("A"), `Expected FirstName starting with A, got ${p.FirstName}`);
    }

    const nonMaleHighBudgetTrips = await client.entitysets("People").query({
      select: ["UserName"],
      filter: (f) =>
        f.and(
          f.not(f.eq("Gender", "Male")),
          f.any("Trips", (t) => t.gt("Budget", 1000)),
        ),
    });
    assert(
      nonMaleHighBudgetTrips.ok,
      nonMaleHighBudgetTrips.ok ? "" : formatFailure(nonMaleHighBudgetTrips),
    );
    assert(
      nonMaleHighBudgetTrips.data.length >= 1,
      "Expected at least 1 non-Male Person with a Trip Budget > 1000",
    );

    const sfAirports = await client.entitysets("Airports").query({
      select: ["IcaoCode", "IataCode", "Name"],
      filter: (f) => f.contains("Name", "San Francisco"),
    });
    assert(sfAirports.ok, sfAirports.ok ? "" : formatFailure(sfAirports));
    assert(
      sfAirports.data.some((a) => a.IataCode === "SFO"),
      `Expected SFO airport in results, got ${JSON.stringify(sfAirports.data)}`,
    );

    return `femaleA=${femaleA.data.length}, nonMaleHighBudget=${nonMaleHighBudgetTrips.data.length}, sfAirports=${sfAirports.data.length}`;
  });

  // 3. Single entity by key + nested $expand
  await runTest("3. Single entity by key + nested $expand", async () => {
    const res = await client.entitysets("People").key("russellwhyte").query({
      select: ["UserName", "FirstName", "Emails", "AddressInfo"],
      expand: {
        Friends: { select: ["UserName", "FirstName"], top: 2 },
        Trips: { select: ["TripId", "Name", "Budget"], top: 2 },
        Photo: { select: ["Id", "Name"] },
      },
    });
    assert(res.ok, res.ok ? "" : formatFailure(res));
    assert(res.data.UserName === "russellwhyte", `Unexpected UserName: ${res.data.UserName}`);
    assert(Array.isArray(res.data.Friends), "Expected Friends array");
    assert(Array.isArray(res.data.Trips), "Expected Trips array");
    assert(
      res.data.Friends.length <= 2,
      `Expected <= 2 expanded Friends, got ${res.data.Friends.length}`,
    );
    assert(
      res.data.Trips.length <= 2,
      `Expected <= 2 expanded Trips, got ${res.data.Trips.length}`,
    );
    return `Friends=${res.data.Friends.length}, Trips=${res.data.Trips.length}, Photo=${res.data.Photo?.Id ?? "null"}`;
  });

  // 4. Chained navigation (multi-hop)
  await runTest("4. Chained navigation (multi-hop)", async () => {
    const tripsRes = await client
      .entitysets("People")
      .key("russellwhyte")
      .navigate("Trips")
      .query({ select: ["TripId", "Name"] });
    assert(tripsRes.ok, tripsRes.ok ? "" : formatFailure(tripsRes));
    assert(tripsRes.data.length >= 1, "Expected at least 1 trip for russellwhyte");

    const tripId = tripsRes.data[0]!.TripId;
    const planItemsRes = await client
      .entitysets("People")
      .key("russellwhyte")
      .navigate("Trips")
      .key(tripId)
      .navigate("PlanItems")
      .query({ select: ["PlanItemId", "ConfirmationCode"] });
    assert(planItemsRes.ok, planItemsRes.ok ? "" : formatFailure(planItemsRes));
    assert(
      Array.isArray(planItemsRes.data),
      "Expected PlanItems array from multi-hop navigation",
    );
    return `trips=${tripsRes.data.length}, planItems(trip ${tripId})=${planItemsRes.data.length}`;
  });

  // 5. Singleton (Me) + singleton navigation
  await runTest("5. Singleton (Me) + singleton navigation", async () => {
    const meRes = await client.singletons("Me").query({
      select: ["UserName", "FirstName", "LastName"],
    });
    assert(meRes.ok, meRes.ok ? "" : formatFailure(meRes));
    assert(
      typeof meRes.data.UserName === "string" && meRes.data.UserName.length > 0,
      "Expected Me.UserName",
    );

    const meFriendsRes = await client
      .singletons("Me")
      .navigate("Friends")
      .query({ select: ["UserName"], top: 3 });
    assert(meFriendsRes.ok, meFriendsRes.ok ? "" : formatFailure(meFriendsRes));
    assert(Array.isArray(meFriendsRes.data), "Expected Me/Friends array");
    return `Me=${meRes.data.UserName}, Friends=${meFriendsRes.data.length}`;
  });

  // 6. Pagination (res.next() and .paginate())
  await runTest("6. Pagination (res.next() and .paginate())", async () => {
    const page1 = await client.entitysets("People").query({ select: ["UserName"] });
    assert(page1.ok, page1.ok ? "" : formatFailure(page1));
    assert(
      typeof page1.next === "function",
      "Expected page1.next to be defined (server-driven paging)",
    );

    const page2 = await page1.next();
    assert(page2.ok, page2.ok ? "" : formatFailure(page2));
    assert(page2.data.length > 0, "Expected non-empty page 2");

    let pageCount = 0;
    let totalItems = 0;
    for await (const page of client.entitysets("People").paginate({ select: ["UserName"] })) {
      assert(page.ok, page.ok ? "" : formatFailure(page));
      pageCount += 1;
      totalItems += page.data.length;
    }
    assert(pageCount >= 2, `Expected >= 2 pages, got ${pageCount}`);
    assert(totalItems >= 15, `Expected >= 15 total People across pages, got ${totalItems}`);
    return `pages=${pageCount}, totalItems=${totalItems}`;
  });

  // 7. ETag / Optimistic Concurrency on People
  await runTest("7. ETag / Optimistic Concurrency on People", async () => {
    const personRes = await client.entitysets("People").key("russellwhyte").query();
    assert(personRes.ok, personRes.ok ? "" : formatFailure(personRes));
    assert(
      typeof personRes.meta.etag === "string" && personRes.meta.etag.length > 0,
      `Expected meta.etag on Person, got ${String(personRes.meta.etag)}`,
    );

    const staleRes = await client
      .entitysets("People")
      .key("russellwhyte")
      .update(
        { FirstName: "Stale" },
        { headers: { "If-Match": 'W/"0000000000000000"' } },
      );
    assert(!staleRes.ok, "Expected stale ETag update to fail");
    assert(
      staleRes.status === 412,
      `Expected HTTP 412 for stale ETag, got ${staleRes.status}`,
    );

    const validRes = await client
      .entitysets("People")
      .key("russellwhyte")
      .update(
        { FirstName: "RussellUpdated" },
        { headers: { "If-Match": personRes.meta.etag } },
      );
    assert(validRes.ok, validRes.ok ? "" : formatFailure(validRes));

    const verifyRes = await client.entitysets("People").key("russellwhyte").query({
      select: ["UserName", "FirstName"],
    });
    assert(verifyRes.ok, verifyRes.ok ? "" : formatFailure(verifyRes));
    assert(
      verifyRes.data.FirstName === "RussellUpdated",
      `Expected updated FirstName "RussellUpdated", got ${verifyRes.data.FirstName}`,
    );

    return `etag=${personRes.meta.etag}, 412 verified, updated="${verifyRes.data.FirstName}"`;
  });

  // 8. Full CRUD lifecycle (create, query, update, delete) on People
  await runTest("8. Full CRUD lifecycle on People", async () => {
    const created = await client.entitysets("People").create(
      {
        UserName: "odata_test_ada",
        FirstName: "Ada",
        LastName: "Lovelace",
        Emails: ["ada@example.com"],
        Gender: "Female",
        AddressInfo: [
          {
            Address: "10 Downing St",
            City: { Name: "London", CountryRegion: "UK", Region: "London" },
          },
        ],
      },
      { prefer: { return_representation: true } },
    );
    assert(created.ok, created.ok ? "" : formatFailure(created));
    assert(
      created.data.UserName === "odata_test_ada",
      `Expected created UserName "odata_test_ada", got ${created.data.UserName}`,
    );

    const fetched = await client.entitysets("People").key("odata_test_ada").query();
    assert(fetched.ok, fetched.ok ? "" : formatFailure(fetched));
    assert(fetched.data.FirstName === "Ada", `Expected FirstName Ada, got ${fetched.data.FirstName}`);
    assert(fetched.data.Gender === "Female", `Expected Gender Female, got ${String(fetched.data.Gender)}`);
    assert(
      fetched.data.AddressInfo[0]?.City?.Name === "London",
      `Expected nested City.Name London, got ${String(fetched.data.AddressInfo[0]?.City?.Name)}`,
    );

    const updated = await client
      .entitysets("People")
      .key("odata_test_ada")
      .update(
        { FirstName: "Augusta" },
        { headers: { "If-Match": fetched.meta.etag ?? "*" } },
      );
    assert(updated.ok, updated.ok ? "" : formatFailure(updated));

    const refetched = await client.entitysets("People").key("odata_test_ada").query({
      select: ["UserName", "FirstName"],
    });
    assert(refetched.ok, refetched.ok ? "" : formatFailure(refetched));
    assert(
      refetched.data.FirstName === "Augusta",
      `Expected updated FirstName Augusta, got ${refetched.data.FirstName}`,
    );

    const deleted = await client
      .entitysets("People")
      .key("odata_test_ada")
      .delete({ headers: { "If-Match": "*" } });
    assert(deleted.ok, deleted.ok ? "" : formatFailure(deleted));

    const afterDelete = await client.entitysets("People").key("odata_test_ada").query();
    assert(
      (!afterDelete.ok && afterDelete.status === 404) ||
        (afterDelete.ok && afterDelete.status === 204 && afterDelete.data === undefined),
      `Expected 404 or 204 empty after delete, got ${afterDelete.status}`,
    );

    const confirmDeleted = await client.entitysets("People").query({
      select: ["UserName"],
      filter: (f) => f.eq("UserName", "odata_test_ada"),
    });
    assert(confirmDeleted.ok, confirmDeleted.ok ? "" : formatFailure(confirmDeleted));
    assert(
      confirmDeleted.data.length === 0,
      `Expected 0 matching People after delete, got ${confirmDeleted.data.length}`,
    );

    return `create + read + patch + delete + post-delete (${afterDelete.status}) verified`;
  });

  // 9. Explicit $ref navigation mutations
  await runTest("9. Explicit $ref navigation mutations", async () => {
    const tempUser = await client.entitysets("People").create({
      UserName: "odata_ref_user",
      FirstName: "Ref",
      LastName: "Tester",
      Gender: "Unknown",
    });
    assert(tempUser.ok, tempUser.ok ? "" : formatFailure(tempUser));

    const photosRes = await client.entitysets("Photos").query({
      select: ["Id", "Name"],
      top: 1,
    });
    assert(photosRes.ok, photosRes.ok ? "" : formatFailure(photosRes));
    assert(photosRes.data.length >= 1, "Expected at least 1 Photo in Photos");
    const photoId = photosRes.data[0]!.Id;

    const setPhoto = await client
      .entitysets("People")
      .key("odata_ref_user")
      .navigate("Photo")
      .ref.set(photoId);
    assert(setPhoto.ok, setPhoto.ok ? "" : formatFailure(setPhoto));

    const checkPhoto = await client
      .entitysets("People")
      .key("odata_ref_user")
      .navigate("Photo")
      .query({ select: ["Id"] });
    assert(checkPhoto.ok, checkPhoto.ok ? "" : formatFailure(checkPhoto));
    assert(
      checkPhoto.data.Id === photoId,
      `Expected Photo.Id ${photoId}, got ${checkPhoto.data.Id}`,
    );

    const delPhoto = await client
      .entitysets("People")
      .key("odata_ref_user")
      .navigate("Photo")
      .ref.delete();
    assert(delPhoto.ok, delPhoto.ok ? "" : formatFailure(delPhoto));

    const addFriend = await client
      .entitysets("People")
      .key("odata_ref_user")
      .navigate("Friends")
      .ref.add("scottketchum");
    assert(addFriend.ok, addFriend.ok ? "" : formatFailure(addFriend));

    const checkFriends1 = await client
      .entitysets("People")
      .key("odata_ref_user")
      .navigate("Friends")
      .query({ select: ["UserName"] });
    assert(checkFriends1.ok, checkFriends1.ok ? "" : formatFailure(checkFriends1));
    assert(
      checkFriends1.data.some((p) => p.UserName === "scottketchum"),
      "Expected scottketchum in Friends after $ref add",
    );

    const removeFriend = await client
      .entitysets("People")
      .key("odata_ref_user")
      .navigate("Friends")
      .ref.remove("scottketchum", { headers: { "If-Match": "*" } });
    assert(removeFriend.ok, removeFriend.ok ? "" : formatFailure(removeFriend));

    const checkFriends2 = await client
      .entitysets("People")
      .key("odata_ref_user")
      .navigate("Friends")
      .query({ select: ["UserName"] });
    assert(checkFriends2.ok, checkFriends2.ok ? "" : formatFailure(checkFriends2));
    assert(
      !checkFriends2.data.some((p) => p.UserName === "scottketchum"),
      "Expected scottketchum removed from Friends after $ref remove",
    );

    const cleanup = await client
      .entitysets("People")
      .key("odata_ref_user")
      .delete({ headers: { "If-Match": "*" } });
    assert(cleanup.ok, cleanup.ok ? "" : formatFailure(cleanup));

    return `Photo(${photoId}) $ref set/delete + Friends $ref add/remove verified`;
  });

  // 10. Unbound & Bound Actions and Functions
  await runTest("10. Unbound & Bound Actions and Functions", async () => {
    const nearest = await client.function("GetNearestAirport", { lat: 33, lon: -118 });
    assert(nearest.ok, nearest.ok ? "" : formatFailure(nearest));
    assert(
      typeof nearest.data.IcaoCode === "string" && nearest.data.IcaoCode.length > 0,
      "Expected Airport from GetNearestAirport",
    );

    const favAirline = await client
      .entitysets("People")
      .key("russellwhyte")
      .function("GetFavoriteAirline");
    assert(favAirline.ok, favAirline.ok ? "" : formatFailure(favAirline));
    assert(
      typeof favAirline.data.AirlineCode === "string",
      "Expected Airline from GetFavoriteAirline",
    );

    const friendsTrips = await client
      .entitysets("People")
      .key("russellwhyte")
      .function("GetFriendsTrips", { userName: "scottketchum" });
    assert(friendsTrips.ok, friendsTrips.ok ? "" : formatFailure(friendsTrips));
    assert(Array.isArray(friendsTrips.data), "Expected Trip[] from GetFriendsTrips");

    const involved = await client
      .entitysets("People")
      .key("russellwhyte")
      .navigate("Trips")
      .key(0)
      .function("GetInvolvedPeople");
    assert(involved.ok, involved.ok ? "" : formatFailure(involved));
    assert(Array.isArray(involved.data), "Expected Person[] from GetInvolvedPeople");

    const shareTrip = await client
      .entitysets("People")
      .key("russellwhyte")
      .action("ShareTrip", { userName: "scottketchum", tripId: 0 });
    assert(shareTrip.ok, shareTrip.ok ? "" : formatFailure(shareTrip));

    const reset = await client.action("ResetDataSource");
    assert(reset.ok, reset.ok ? "" : formatFailure(reset));

    return `nearest=${nearest.data.IcaoCode}, favAirline=${favAirline.data.AirlineCode}, friendsTrips=${friendsTrips.data.length}, involved=${involved.data.length}`;
  });

  // 11. Typed callback $batch (mixed reads + write changeset)
  await runTest("11. Typed callback $batch (mixed reads + write changeset)", async () => {
    const batchRes = await client.batch((b) => ({
      me: b.singletons("Me").query({ select: ["UserName"] }),
      airlines: b.entitysets("Airlines").query({ select: ["AirlineCode", "Name"], top: 3 }),
      // ODataWCFService emits an invalid "HTTP/1.1 0 Unknown Status Code" for FunctionImport inside $batch
      // (GetNearestAirport is verified directly in Test 10), so query Airports('KLAX') here instead.
      airport: b.entitysets("Airports").key("KLAX").query({ select: ["IcaoCode", "Name"] }),
      created: b.entitysets("People").create({
        UserName: "odata_batch_user",
        FirstName: "Batch",
        LastName: "User",
        Gender: "Unknown",
      }),
    }));

    assert(batchRes.ok, batchRes.ok ? "" : formatFailure(batchRes));

    const { me, airlines, airport, created } = batchRes.data;
    assert(me.ok, me.ok ? "" : `batch.me failed: ${formatFailure(me)}`);
    assert(airlines.ok, airlines.ok ? "" : `batch.airlines failed: ${formatFailure(airlines)}`);
    assert(airport.ok, airport.ok ? "" : `batch.airport failed: ${formatFailure(airport)}`);
    assert(created.ok, created.ok ? "" : `batch.created failed: ${formatFailure(created)}`);

    assert(typeof me.data.UserName === "string", "Expected Me.UserName in batch");
    assert(airlines.data.length === 3, `Expected 3 airlines in batch, got ${airlines.data.length}`);
    assert(
      airport.data.IcaoCode === "KLAX",
      `Expected KLAX airport in batch, got ${airport.data.IcaoCode}`,
    );

    const persisted = await client.entitysets("People").key("odata_batch_user").query({
      select: ["UserName", "FirstName"],
    });
    assert(persisted.ok, persisted.ok ? "" : formatFailure(persisted));
    assert(persisted.data.UserName === "odata_batch_user", "Expected batch-created user to persist");

    const reset = await client.action("ResetDataSource");
    assert(reset.ok, reset.ok ? "" : formatFailure(reset));

    return `me=${me.data.UserName}, airlines=${airlines.data.length}, airport=${airport.data.IcaoCode}, created persisted`;
  });

  // Summary
  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.length - passedCount;
  console.log("\n=== TripPinServiceRW Live Test Summary ===");
  for (const r of results) {
    console.log(
      `${r.passed ? "PASS" : "FAIL"} | ${String(r.durationMs).padStart(4)}ms | ${r.name} | ${r.detail}`,
    );
  }
  console.log(`\nTotal: ${results.length}, Passed: ${passedCount}, Failed: ${failedCount}`);

  if (failedCount > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
