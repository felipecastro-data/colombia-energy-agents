import { describe, expect, it } from "vitest";
import { aggregateDaily, emptyRow, parsePlants, plantGeneration, xmPost } from "./xm.ts";

const hours = (v: number) => Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`Hour${String(i + 1).padStart(2, "0")}`, v]));

describe("aggregateDaily", () => {
  it("aggregates every metric for one day", () => {
    const price = { ...hours(500), Hour01: 400, Hour24: 700 };
    const rows = aggregateDaily(
      {
        PrecBolsNaci: [{ Date: "2026-10-20", HourlyEntities: [{ Values: price }] }],
        DemaReal: [{ Date: "2026-10-20", HourlyEntities: [{ Values: hours(10_000_000) }] }],
        Gene: [{
          Date: "2026-10-20",
          HourlyEntities: [
            { Values: { code: "H1", ...hours(5_000_000) } },
            { Values: { code: "T1", ...hours(1_000_000) } },
            { Values: { code: "??", ...hours(100_000) } },
          ],
        }],
        PorcVoluUtilDiar: [{ Date: "2026-10-20", DailyEntities: [{ Values: { Value: 0.6234 } }] }],
        AporEner: [{ Date: "2026-10-20", DailyEntities: [{ Values: { Value: 150_000_000 } }] }],
        AporEnerMediHist: [{ Date: "2026-10-20", DailyEntities: [{ Value: 200_000_000 }] }],
        factorEmisionCO2e: [{ Date: "2026-10-20", HourlyEntities: [{ Values: hours(150) }] }],
      },
      { H1: "HIDRAULICA", T1: "TERMICA" },
    );
    expect(rows).toEqual([{
      date: "2026-10-20",
      price_avg: 504.17, price_min: 400, price_max: 700,
      demand_gwh: 240,
      hydro_gwh: 120, thermal_gwh: 24, solar_gwh: 0, wind_gwh: 0, cogen_gwh: 0, other_gwh: 2.4,
      reservoir_pct: 62.34, inflows_gwh: 150, inflows_mean_gwh: 200, co2_g_kwh: 150,
    }]);
  });

  it("sums generation over several Items for the same day", () => {
    const rows = aggregateDaily(
      {
        Gene: [
          { Date: "2026-10-20", HourlyEntities: [{ Values: { code: "H1", ...hours(1_000_000) } }] },
          { Date: "2026-10-20", HourlyEntities: [{ Values: { code: "H2", ...hours(2_000_000) } }] },
        ],
      },
      { H1: "HIDRAULICA", H2: "HIDRAULICA" },
    );
    expect(rows[0]?.hydro_gwh).toBe(72);
  });

  it("skips empty hours and leaves missing metrics null", () => {
    const rows = aggregateDaily(
      { PrecBolsNaci: [{ Date: "2026-10-21", HourlyEntities: [{ Values: { Hour01: 300, Hour02: "", Hour03: null } }] }] },
      {},
    );
    expect(rows[0]).toEqual(emptyRow("2026-10-21", { price_avg: 300, price_min: 300, price_max: 300 }));
  });
});

describe("parsePlants", () => {
  it("maps plant codes to upper-cased types and names", () => {
    expect(parsePlants({ Items: [
      { ListEntities: [{ Values: { Code: "GVIO", Type: "HIDRAULICA", Name: "GUAVIO " } }] },
      { ListEntities: [{ Values: { Code: "S1", Type: "Solar" } }] },
      {},
    ] })).toEqual({ GVIO: { type: "HIDRAULICA", name: "GUAVIO" }, S1: { type: "SOLAR", name: "S1" } });
  });
});

describe("plantGeneration", () => {
  it("sums each plant's hours for the day, over several Items", () => {
    expect(plantGeneration({
      Gene: [
        { Date: "2026-10-20", HourlyEntities: [{ Values: { code: "H1", ...hours(1000.4) } }] },
        { Date: "2026-10-20", HourlyEntities: [{ Values: { code: "H1", Hour01: 5 } }, { Values: { code: "S1", Hour12: 7 } }] },
        { Date: "2026-10-21", HourlyEntities: [{ Values: { code: "H1", Hour01: 9 } }] },
      ],
    }, "2026-10-20")).toEqual({ H1: 24015, S1: 7 });
  });
});

describe("aggregateDaily plant types", () => {
  it("counts plants listed in lower case under their type", () => {
    const rows = aggregateDaily(
      { Gene: [{ Date: "2026-10-20", HourlyEntities: [{ Values: { code: "S1", ...hours(1_000_000) } }] }] },
      { S1: "Solar" },
    );
    expect(rows[0]?.solar_gwh).toBe(24);
  });
});

describe("xmPost", () => {
  const dnsError = () => new Response("error code: 1016", { status: 530 });

  it("retries until XM answers", async () => {
    let calls = 0;
    const fetchFn = async () => (++calls < 3 ? dnsError() : Response.json({ Items: [] }));
    expect(await xmPost("hourly", {}, fetchFn, [0, 0, 0])).toEqual({ Items: [] });
    expect(calls).toBe(3);
  });

  it("gives up after the last wait and names the cause", async () => {
    let calls = 0;
    const fetchFn = async () => (calls++, dnsError());
    await expect(xmPost("daily", { MetricId: "X" }, fetchFn, [0, 0])).rejects.toThrow(
      'XM daily failed (HTTP 530: error code: 1016) for {"MetricId":"X"}',
    );
    expect(calls).toBe(3);
  });
});
