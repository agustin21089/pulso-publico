// src/domain.ts
function status(value, alert, evacuation) {
  return evacuation !== null && value >= evacuation ? "evacuaci\xF3n" : alert !== null && value >= alert ? "alerta" : alert === null ? "umbral desconocido" : "bajo alerta";
}
function numberOrNull(v) {
  if (v === null || v === void 0 || v === "") return null;
  if (typeof v !== "number" && typeof v !== "string")
    throw Error("Tipo num\xE9rico inv\xE1lido");
  if (typeof v === "string" && !v.trim()) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw Error("Valor num\xE9rico inv\xE1lido");
  return n;
}
function validateMeasurement(m) {
  if (!Number.isFinite(m.value) || !Number.isFinite(Date.parse(m.observed_at)) || !m.station_id || !m.source)
    throw Error("Medici\xF3n inv\xE1lida");
}
function deduplicate(rows2) {
  const out = /* @__PURE__ */ new Map();
  for (const r of rows2) {
    validateMeasurement(r);
    const k = [r.station_id, r.series_id, r.observed_at].join("|");
    const old = out.get(k);
    if (old && old.value !== r.value) throw Error("Duplicado contradictorio");
    out.set(k, r);
  }
  return [...out.values()].sort(
    (a, b) => a.observed_at.localeCompare(b.observed_at)
  );
}

// src/analysis.ts
function isDay(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && (/* @__PURE__ */ new Date(value + "T00:00:00Z")).toISOString().slice(0, 10) === value;
}
function addDays(day, n) {
  if (!isDay(day)) throw Error("Fecha inv\xE1lida");
  return new Date(Date.parse(day + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
}

// src/connectors/pna.ts
var PNA_CURRENT = "https://contenidosweb.prefecturanaval.gob.ar/alturas/index.php";
var clean = (s) => s.replace(/<[^>]*>/g, "").replace(/&nbsp;|&#160;/g, " ").trim();
function number(s) {
  if (!/^-?\d+(?:[.,]\d+)?$/.test(s)) throw Error("Altura PNA inv\xE1lida.");
  const n = Number(s.replace(",", "."));
  if (!Number.isFinite(n) || n <= -999 || Math.abs(n) > 1e6)
    throw Error("Altura PNA fuera de rango.");
  return n;
}
function timestamp(s) {
  const m = /^(\d{2})\/([A-Z]{3})\/(\d{2})\s*-\s*(\d{2})(\d{2})$/.exec(s);
  const months = [
    "ENE",
    "FEB",
    "MAR",
    "ABR",
    "MAY",
    "JUN",
    "JUL",
    "AGO",
    "SEP",
    "OCT",
    "NOV",
    "DIC"
  ];
  const month = m?.[2] === "DEC" ? "DIC" : m?.[2];
  if (!m || !month || !months.includes(month) || +m[4] > 23 || +m[5] > 59)
    throw Error("Fecha/hora PNA inv\xE1lida.");
  const day = `20${m[3]}-${String(months.indexOf(month) + 1).padStart(2, "0")}-${m[1]}`;
  if (!isDay(day)) throw Error("Fecha PNA inexistente.");
  return (/* @__PURE__ */ new Date(`${day}T${m[4]}:${m[5]}:00-03:00`)).toISOString();
}
function normalizePnaRosario(body, station, prior, start, end, acquiredAt, raw) {
  if (station.id !== "ina:34" || station.external_id !== "280" || station.name !== "Rosario")
    throw Error("Identidad PNA/INA de Rosario no verificada.");
  const rows2 = [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]).filter(
    (r) => /<th\b[^>]*data-label="Puerto:"[^>]*>\s*ROSARIO\s*<\/th>/i.test(r)
  );
  if (rows2.length !== 1 || !/href="\/alturas\/\?page=historico&tiempo=7&id=280\s*"/.test(rows2[0]))
    throw Error("Fila o identificador de puerto Rosario PNA cambiaron.");
  const cells = new Map(
    [
      ...rows2[0].matchAll(
        /<td\b[^>]*data-label="([^"]+)"[^>]*>([\s\S]*?)<\/td>/gi
      )
    ].map((m) => [m[1], clean(m[2])])
  );
  const value = number(cells.get("Ultimo Registro:") ?? ""), observed_at = timestamp(cells.get("Fecha Hora:") ?? "");
  const previousValue = number(cells.get("Registro Anterior:") ?? ""), previousAt = timestamp(cells.get("Fecha Anterior:") ?? "");
  if (observed_at < previousAt || observed_at > acquiredAt)
    throw Error("Cronolog\xEDa PNA inv\xE1lida o futura.");
  const last = prior.filter((m) => m.station_id === station.id).toSorted((a, b) => a.observed_at.localeCompare(b.observed_at)).at(-1);
  const day = observed_at.slice(0, 10);
  const measurements = [];
  if (day >= start && day < end && (!last || observed_at > last.observed_at))
    measurements.push({
      station_id: station.id,
      series_id: "34",
      observed_at,
      value,
      unit: "m",
      kind: "observation",
      source: PNA_CURRENT,
      source_updated_at: null,
      published_at: null,
      ingested_at: acquiredAt,
      raw_file: raw,
      quality: [
        "source_quality_unverified",
        "pna_port_id_matches_ina_external_id",
        "normalized_series_ina_34_pna_port_280",
        "pna_latest_direct_observation",
        "pna_civil_time_converted_argentina_utc_minus_03",
        "threshold_validity_unknown"
      ],
      trend_m_per_day: null,
      status: status(value, station.alert, station.evacuation)
    });
  return {
    measurements,
    report: {
      port_id: "280",
      latest_observed_at: observed_at,
      latest_value_m: value,
      added: measurements.length,
      previous_matches_ina: prior.some(
        (m) => m.station_id === station.id && m.observed_at === previousAt && m.value === previousValue
      ),
      thresholds_policy: "INA catalogue references retained; PNA page thresholds not substituted"
    }
  };
}
async function ingestPnaRosario(t, stations, prior, start, end, previous) {
  const station = stations.find((s) => s.id === "ina:34");
  if (!station)
    throw Error("Falta estaci\xF3n Rosario INA para vincular puerto PNA.");
  let response;
  try {
    response = await t.get("pna-current.html", PNA_CURRENT, {
      timeoutSeconds: 45,
      retries: 1
    });
  } catch (error) {
    if (t.offline) throw error;
    const measurements = retainedPnaObservations(
      previous,
      station,
      prior,
      start,
      end,
      t.acquiredAt
    );
    console.warn(
      "PNA no responde: se conservan \xFAnicamente lecturas previas verificadas, con su fecha original."
    );
    return {
      measurements,
      report: {
        port_id: "280",
        acquisition_failed: true,
        retained_observations: measurements.length,
        retained_latest: measurements.at(-1)?.observed_at ?? null,
        warning: "La fuente PNA no respondi\xF3; no se inventa una observaci\xF3n nueva."
      }
    };
  }
  const { body, record } = response;
  return normalizePnaRosario(
    body,
    station,
    prior,
    start,
    end,
    record.ingested_at,
    record.path
  );
}
function retainedPnaObservations(previous, station, prior, start, end, acquiredAt) {
  if (!previous || previous.metadata.distribution_mode === "browser_import" || station.id !== "ina:34" || station.external_id !== "280")
    return [];
  const latest2 = prior.filter((m) => m.station_id === station.id).map((m) => m.observed_at).sort().at(-1) ?? "";
  return previous.measurements.filter(
    (m) => m.station_id === station.id && m.series_id === "34" && m.source === PNA_CURRENT && m.kind === "observation" && m.unit === "m" && Number.isFinite(m.value) && Math.abs(m.value) < 1e6 && m.quality.includes("pna_port_id_matches_ina_external_id") && Number.isFinite(Date.parse(m.observed_at)) && m.observed_at > latest2 && m.observed_at <= acquiredAt && m.observed_at.slice(0, 10) >= start && m.observed_at.slice(0, 10) < end
  ).map((m) => ({
    ...m,
    quality: [
      .../* @__PURE__ */ new Set([
        ...m.quality,
        "previously_acquired_pna_observation_retained_source_unavailable"
      ])
    ]
  })).toSorted((a, b) => a.observed_at.localeCompare(b.observed_at));
}

// src/rosario-feed.ts
async function fetchRosarioFeed(endpoint, signal) {
  if (!/^https:\/\/pulso-rosario\.[a-z0-9-]+\.workers\.dev\/v1\/rosario$/.test(endpoint))
    throw Error("Origen del recolector no permitido");
  const timeout = AbortSignal.timeout(5e3);
  const response = await fetch(endpoint, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: "error", cache: "no-store" });
  if (!response.ok) throw Error("Recolector de Rosario no disponible");
  const body = await response.text();
  if (body.length > 65536) throw Error("Respuesta inesperada del recolector");
  return JSON.parse(body);
}
function timestamp2(x) {
  return typeof x === "string" && Number.isFinite(Date.parse(x)) && new Date(x).toISOString() === x;
}
function mergeRosarioFeed(data, payload, now = Date.now()) {
  const station = data.stations.find((s) => s.id === "ina:34");
  if (data.metadata.distribution_mode !== "public_observations" || station?.external_id !== "280" || station.name !== "Rosario")
    throw Error("Destino de Rosario no autorizado");
  const f = payload;
  if (f?.version !== 1 || f.port_id !== "280" || f.station_id !== station.id || f.unit !== "m" || f.source !== PNA_CURRENT || !Array.isArray(f.readings) || !f.readings.length || f.readings.length > 168 || typeof f.check?.ok !== "boolean" || !timestamp2(f.check.checked_at) || Date.parse(f.check.checked_at) > now + 6e4)
    throw Error("Formato del recolector inv\xE1lido");
  const existing = new Map(data.measurements.filter((m) => m.station_id === station.id).map((m) => [m.observed_at, m.value]));
  const latest2 = Array.from(existing.keys()).sort().at(-1) ?? "";
  let previous = "";
  const added = [];
  for (const r of f.readings) {
    if (!timestamp2(r.observed_at) || !timestamp2(r.ingested_at) || r.observed_at <= previous || r.observed_at > r.ingested_at || r.ingested_at > f.check.checked_at || Date.parse(r.observed_at) > now || !Number.isFinite(r.value) || r.value < -5 || r.value > 20 || !/^[a-f0-9]{64}$/.test(r.sha256))
      throw Error("Lectura de Rosario inv\xE1lida");
    previous = r.observed_at;
    if (existing.has(r.observed_at) && existing.get(r.observed_at) !== r.value)
      throw Error("Lectura contradictoria para Rosario");
    if (r.observed_at <= latest2 || r.observed_at.slice(0, 10) < data.metadata.start) continue;
    added.push({
      station_id: station.id,
      series_id: "34",
      kind: "observation",
      unit: "m",
      source: PNA_CURRENT,
      value: r.value,
      observed_at: r.observed_at,
      ingested_at: r.ingested_at,
      source_updated_at: null,
      published_at: null,
      quality: [
        "source_quality_unverified",
        "pna_port_id_matches_ina_external_id",
        "normalized_series_ina_34_pna_port_280",
        "pna_latest_direct_observation",
        "pna_civil_time_converted_argentina_utc_minus_03",
        "threshold_validity_unknown",
        "pna_cloudflare_worker",
        "sha256_" + r.sha256
      ],
      raw_file: "Original privado PNA",
      trend_m_per_day: null,
      status: status(r.value, station.alert, station.evacuation)
    });
  }
  const last = f.readings.at(-1);
  if (latest2 > last.observed_at) return data;
  const day = last.observed_at.slice(0, 10);
  return {
    ...data,
    measurements: added.length ? [...data.measurements, ...added].sort((a, b) => a.observed_at.localeCompare(b.observed_at)) : data.measurements,
    metadata: {
      ...data.metadata,
      end: day > data.metadata.end ? day : data.metadata.end,
      generated_at: last.ingested_at > data.metadata.generated_at ? last.ingested_at : data.metadata.generated_at,
      pna_status: {
        available: f.check.ok && now - Date.parse(f.check.checked_at) < 2 * 36e5,
        checked_at: f.check.checked_at,
        latest_observed_at: last.observed_at,
        latest_value_m: last.value
      }
    }
  };
}

// config/rosario-feed.json
var rosario_feed_default = { endpoint: "https://pulso-rosario.agustin21089.workers.dev/v1/rosario" };

// scripts/pages-refresh-entry.ts
import { createHash as createHash6 } from "node:crypto";
import { readFile as readFile5, writeFile as writeFile6 } from "node:fs/promises";

// src/connectors/unl.ts
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
var unlUrl = "https://cim.fich.unl.edu.ar/rios/parana/alturas";
var argentinaDay = (time) => new Date(time - 3 * 36e5).toISOString().slice(0, 10);
function parseUnl(html2, day) {
  const text2 = (s) => s.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  const date = new Intl.DateTimeFormat("es-AR", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC"
  }).format(new Date(day));
  const page = text2(html2).toLowerCase();
  if (!page.includes("correspondientes a la fecha " + date) || !page.includes("expresados en metros") || !page.includes("prefectura naval argentina"))
    throw Error("Fecha, unidad o procedencia UNL no verificada");
  const rows2 = [...html2.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) => [...r[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => text2(c[1])));
  const matches = rows2.filter((r) => r[0] === "Rosario" && r[1] === "Paran\xE1");
  if (!rows2.some((r) => r.slice(0, 3).join("|") === "Puerto|R\xEDo|Altura/Caudal") || matches.length !== 1 || matches[0].length !== 9 || !/^-?\d{1,2},\d{2}$/.test(matches[0][2]))
    throw Error("Fila de Rosario UNL inv\xE1lida");
  const value = Number(matches[0][2].replace(",", "."));
  if (value < -5 || value > 20) throw Error("Nivel UNL fuera de rango");
  return {
    day,
    value,
    unit: "m",
    port: "Rosario",
    river: "Paran\xE1",
    observed_at: null,
    source: unlUrl,
    provider: "CIM-FICH-UNL / Prefectura Naval Argentina"
  };
}
async function fetchUnl(day) {
  const response = await fetch(unlUrl, { redirect: "error", signal: AbortSignal.timeout(15e3) });
  if (!response.ok) throw Error("UNL HTTP " + response.status);
  const body = Buffer.from(await response.arrayBuffer());
  const sha256 = createHash("sha256").update(body).digest("hex");
  await mkdir("data/unl", { recursive: true });
  await writeFile("data/unl/" + sha256 + ".html", body);
  return { ...parseUnl(body.toString(), day), sha256, fetched_at: (/* @__PURE__ */ new Date()).toISOString() };
}

// src/ingest-public.ts
import { readFile as readFile3, writeFile as writeFile4 } from "node:fs/promises";
import { createHash as createHash4 } from "node:crypto";

// src/connectors/transport.ts
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile as writeFile2, mkdir as mkdir2 } from "node:fs/promises";
import { createHash as createHash2 } from "node:crypto";
var exec = promisify(execFile);
var Transport = class {
  records = [];
  offline;
  acquiredAt;
  rawRoot;
  constructor(offline2, acquiredAt = (/* @__PURE__ */ new Date()).toISOString(), rawRoot = "data/raw") {
    this.offline = offline2;
    this.acquiredAt = acquiredAt;
    this.rawRoot = rawRoot;
  }
  async get(name, url, options) {
    return this.request(name, url, void 0, options);
  }
  async post(name, url, payload) {
    return this.request(name, url, JSON.stringify(payload));
  }
  async request(name, url, requestBody, options = { timeoutSeconds: 45, retries: 2 }) {
    if (!Number.isInteger(options.timeoutSeconds) || options.timeoutSeconds < 1 || options.timeoutSeconds > 45 || !Number.isInteger(options.retries) || options.retries < 0 || options.retries > 2)
      throw Error("Opciones de transporte inv\xE1lidas");
    const alias = `${this.rawRoot}/${name}`;
    let body;
    let ingested_at = this.acquiredAt;
    if (this.offline) {
      body = await readFile(alias, "utf8");
      const records = JSON.parse(
        await readFile(`${this.rawRoot}/manifest.json`, "utf8")
      );
      const original = records.find((r) => (r.alias ?? r.path) === alias);
      if (!original) throw Error(`Sin procedencia para ${name}`);
      if (original.url !== url || (original.method ?? "GET") !== (requestBody === void 0 ? "GET" : "POST") || original.request_body !== requestBody)
        throw Error(`La solicitud no coincide con la procedencia: ${name}`);
      if (createHash2("sha256").update(body).digest("hex") !== original.sha256)
        throw Error(`Integridad fallida: ${name}`);
      ingested_at = original.ingested_at;
    } else {
      const result2 = await exec(
        "curl",
        [
          "--fail",
          "--location",
          "--silent",
          "--show-error",
          "--max-time",
          String(options.timeoutSeconds),
          "--retry",
          String(options.retries),
          "--retry-delay",
          "1",
          "--retry-max-time",
          String(options.timeoutSeconds * (options.retries + 1)),
          ...requestBody === void 0 ? [] : [
            "--request",
            "POST",
            "--header",
            "Content-Type: application/json; charset=utf-8",
            "--data-binary",
            requestBody
          ],
          url
        ],
        { maxBuffer: 40 * 1024 * 1024 }
      );
      body = result2.stdout;
    }
    const sha256 = createHash2("sha256").update(body).digest("hex");
    const path = `${this.rawRoot}/objects/${sha256}`;
    await mkdir2(`${this.rawRoot}/objects`, { recursive: true });
    try {
      await writeFile2(path, body, { flag: "wx" });
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      if (createHash2("sha256").update(await readFile(path)).digest("hex") !== sha256)
        throw Error(`Objeto original alterado: ${name}`);
    }
    const record = {
      url,
      path,
      alias,
      sha256,
      ingested_at,
      ...requestBody === void 0 ? {} : { method: "POST", request_body: requestBody }
    };
    this.records.push(record);
    return { body, record };
  }
  async saveAliases() {
    for (const r of this.records) {
      await writeFile2(r.alias, await readFile(r.path));
    }
    await writeFile2(
      `${this.rawRoot}/manifest.json`,
      JSON.stringify(this.records, null, 2) + "\n"
    );
  }
};

// config/stations.json
var stations_default = [
  {
    series_id: 55,
    name: "Puerto Pilcomayo",
    network: "alturas_prefe"
  },
  {
    series_id: 57,
    name: "Puerto Formosa",
    network: "alturas_prefe"
  },
  {
    series_id: 58,
    name: "Bermejo",
    network: "alturas_prefe"
  },
  {
    series_id: 59,
    name: "Isla del Cerrito",
    network: "alturas_prefe"
  },
  {
    series_id: 8,
    name: "Andresito",
    network: "alturas_prefe"
  },
  {
    series_id: 9,
    name: "Puerto Iguaz\xFA",
    network: "alturas_prefe"
  },
  {
    series_id: 10,
    name: "Libertad",
    network: "alturas_prefe"
  },
  {
    series_id: 11,
    name: "El Dorado",
    network: "alturas_prefe"
  },
  {
    series_id: 12,
    name: "Libertador",
    network: "alturas_prefe"
  },
  {
    series_id: 13,
    name: "Santa Ana",
    network: "alturas_prefe"
  },
  {
    series_id: 14,
    name: "Posadas",
    network: "alturas_prefe"
  },
  {
    series_id: 15,
    name: "Ituzaing\xF3",
    network: "alturas_prefe"
  },
  {
    series_id: 16,
    name: "It\xE1 Ibat\xE9",
    network: "alturas_prefe"
  },
  {
    series_id: 17,
    name: "Itat\xED",
    network: "alturas_prefe"
  },
  {
    series_id: 18,
    name: "Paso de la Patria",
    network: "alturas_prefe"
  },
  {
    series_id: 19,
    name: "Corrientes",
    network: "alturas_prefe"
  },
  {
    series_id: 20,
    name: "Barranqueras",
    network: "alturas_prefe"
  },
  {
    series_id: 21,
    name: "Empedrado",
    network: "alturas_prefe"
  },
  {
    series_id: 22,
    name: "Bella Vista",
    network: "alturas_prefe"
  },
  {
    series_id: 23,
    name: "Goya",
    network: "alturas_prefe"
  },
  {
    series_id: 24,
    name: "Reconquista",
    network: "alturas_prefe"
  },
  {
    series_id: 25,
    name: "Esquina",
    network: "alturas_prefe"
  },
  {
    series_id: 26,
    name: "La Paz",
    network: "alturas_prefe"
  },
  {
    series_id: 27,
    name: "Santa Elena",
    network: "alturas_prefe"
  },
  {
    series_id: 28,
    name: "Hernandarias",
    network: "alturas_prefe"
  },
  {
    series_id: 29,
    name: "Paran\xE1",
    network: "alturas_prefe"
  },
  {
    series_id: 30,
    name: "Santa Fe",
    network: "alturas_prefe"
  },
  {
    series_id: 31,
    name: "Diamante",
    network: "alturas_prefe"
  },
  {
    series_id: 32,
    name: "Victoria",
    network: "alturas_prefe"
  },
  {
    series_id: 33,
    name: "San Lorenzo (San Mart\xEDn)",
    network: "alturas_prefe"
  },
  {
    series_id: 34,
    name: "Rosario",
    network: "alturas_prefe"
  },
  {
    series_id: 35,
    name: "Villa Constituci\xF3n",
    network: "alturas_prefe"
  },
  {
    series_id: 36,
    name: "San Nicol\xE1s",
    network: "alturas_prefe"
  },
  {
    series_id: 37,
    name: "Ramallo",
    network: "alturas_prefe"
  },
  {
    series_id: 38,
    name: "San Pedro",
    network: "alturas_prefe"
  },
  {
    series_id: 39,
    name: "Baradero",
    network: "alturas_prefe"
  },
  {
    series_id: 40,
    name: "Z\xE1rate",
    network: "alturas_prefe"
  },
  {
    series_id: 41,
    name: "Campana",
    network: "alturas_prefe"
  },
  {
    series_id: 42,
    name: "Escobar",
    network: "alturas_prefe"
  },
  {
    series_id: 43,
    name: "Villa Paranacito",
    network: "alturas_prefe"
  },
  {
    series_id: 44,
    name: "Canal Nuevo",
    network: "alturas_prefe"
  },
  {
    series_id: 45,
    name: "Ibicuy",
    network: "alturas_prefe"
  },
  {
    series_id: 46,
    name: "Puerto Ruiz",
    network: "alturas_prefe"
  },
  {
    series_id: 47,
    name: "Mart\xEDn Garc\xEDa",
    network: "alturas_prefe"
  },
  {
    series_id: 48,
    name: "Guazucito",
    network: "alturas_prefe"
  },
  {
    series_id: 49,
    name: "Tigre",
    network: "alturas_prefe"
  },
  {
    series_id: 50,
    name: "Dique Luj\xE1n",
    network: "alturas_prefe"
  },
  {
    series_id: 51,
    name: "Chan\xE1 Min\xED",
    network: "alturas_prefe"
  }
];

// src/connectors/ina.ts
var base = "https://alerta.ina.gob.ar/a5";
function object(x) {
  if (!x || typeof x !== "object" || Array.isArray(x))
    throw Error("Objeto INA inv\xE1lido");
  return x;
}
function rows(x) {
  if (Array.isArray(x)) return x;
  const o = object(x);
  if (!Array.isArray(o.rows)) throw Error("Respuesta INA sin filas");
  return o.rows;
}
function text(x) {
  if (typeof x !== "string") throw Error("Texto INA inv\xE1lido");
  return x;
}
async function ingestIna(t, start, end) {
  const catalog = rows(
    JSON.parse(
      (await t.get(
        "ina-catalog.json",
        `${base}/obs/puntual/series?format=json`
      )).body
    )
  );
  const stations = [];
  const measurements = [];
  for (const entry of stations_default) {
    const s = object(catalog.find((x) => object(x).id === entry.series_id));
    const e = object(s.estacion), v = object(s.var), proc = object(s.procedimiento), units = object(s.unidades), geom = object(e.geom);
    if (e.tabla !== entry.network || e.nombre !== entry.name || v.id !== 2 || proc.id !== 1 || units.abrev !== "m")
      throw Error(`Metadatos cambiaron para ${entry.name}`);
    if (!Array.isArray(geom.coordinates) || geom.coordinates.length !== 2)
      throw Error("Coordenadas ausentes");
    const longitude = numberOrNull(geom.coordinates[0]), latitude = numberOrNull(geom.coordinates[1]);
    if (longitude === null || latitude === null || Math.abs(longitude) > 180 || Math.abs(latitude) > 90)
      throw Error("Coordenadas inv\xE1lidas");
    const station = {
      id: `ina:${e.id}`,
      name: text(e.nombre),
      river: text(e.rio),
      country: text(e.pais),
      region: null,
      longitude,
      latitude,
      external_id: e.id_externo === null ? null : text(e.id_externo),
      source: base,
      gauge_zero: numberOrNull(e.cero_ign),
      alert: numberOrNull(e.nivel_alerta),
      evacuation: numberOrNull(e.nivel_evacuacion)
    };
    stations.push(station);
    const file = `ina-${s.id}-${start}-${end}.json`, url = `${base}/obs/puntual/series/${s.id}/observaciones?timestart=${start}&timeend=${end}&format=json`;
    const { body, record } = await t.get(file, url);
    for (const item of rows(JSON.parse(body))) {
      const o = object(item);
      if (o.series_id !== s.id) throw Error("Serie INA incorrecta");
      const value = numberOrNull(o.valor);
      if (value === null) continue;
      const observed_at = text(o.timestart);
      if (!/Z$|[+-]\d{2}:\d{2}$/.test(observed_at) || !Number.isFinite(Date.parse(observed_at)))
        throw Error("Timestamp INA sin zona v\xE1lida");
      const day = observed_at.slice(0, 10);
      if (day < start || day >= end || Date.parse(observed_at) > Date.parse(t.acquiredAt))
        continue;
      measurements.push({
        station_id: station.id,
        series_id: String(s.id),
        observed_at,
        value,
        unit: "m",
        kind: "observation",
        source: url,
        source_updated_at: typeof o.timeupdate === "string" ? o.timeupdate : null,
        published_at: null,
        ingested_at: record.ingested_at,
        quality: ["source_quality_unverified", "threshold_validity_unknown"],
        raw_file: record.path,
        trend_m_per_day: null,
        status: status(value, station.alert, station.evacuation)
      });
    }
  }
  const levels = deduplicate(measurements);
  for (const s of stations) {
    const points = levels.filter((m) => m.station_id === s.id);
    for (let i = 1; i < points.length; i++) {
      const days = (Date.parse(points[i].observed_at) - Date.parse(points[i - 1].observed_at)) / 864e5;
      if (days > 0 && days <= 1.5)
        points[i].trend_m_per_day = (points[i].value - points[i - 1].value) / days;
    }
  }
  return { stations, measurements: levels, catalogRows: catalog.length, catalog };
}

// node_modules/csv-parse/lib/api/CsvError.js
var CsvError = class _CsvError extends Error {
  constructor(code, message, options, ...contexts) {
    if (Array.isArray(message)) message = message.join(" ").trim();
    super(message);
    if (Error.captureStackTrace !== void 0) {
      Error.captureStackTrace(this, _CsvError);
    }
    this.code = code;
    for (const context of contexts) {
      for (const key in context) {
        const value = context[key];
        this[key] = Buffer.isBuffer(value) ? value.toString(options.encoding) : value == null ? value : JSON.parse(JSON.stringify(value));
      }
    }
  }
};

// node_modules/csv-parse/lib/utils/is_object.js
var is_object = function(obj) {
  return typeof obj === "object" && obj !== null && !Array.isArray(obj);
};

// node_modules/csv-parse/lib/api/normalize_columns_array.js
var normalize_columns_array = function(columns) {
  const normalizedColumns = [];
  for (let i = 0, l = columns.length; i < l; i++) {
    const column = columns[i];
    if (column === void 0 || column === null || column === false) {
      normalizedColumns[i] = { disabled: true };
    } else if (typeof column === "string" || typeof column === "number") {
      normalizedColumns[i] = { name: `${column}` };
    } else if (is_object(column)) {
      if (typeof column.name !== "string") {
        throw new CsvError("CSV_OPTION_COLUMNS_MISSING_NAME", [
          "Option columns missing name:",
          `property "name" is required at position ${i}`,
          "when column is an object literal"
        ]);
      }
      normalizedColumns[i] = column;
    } else {
      throw new CsvError("CSV_INVALID_COLUMN_DEFINITION", [
        "Invalid column definition:",
        "expect a string or a literal object,",
        `got ${JSON.stringify(column)} at position ${i}`
      ]);
    }
  }
  return normalizedColumns;
};

// node_modules/csv-parse/lib/utils/ResizeableBuffer.js
var ResizeableBuffer = class {
  constructor(size = 100) {
    this.size = size;
    this.length = 0;
    this.buf = Buffer.allocUnsafe(size);
  }
  prepend(val) {
    if (Buffer.isBuffer(val)) {
      const length = this.length + val.length;
      if (length >= this.size) {
        this.resize();
        if (length >= this.size) {
          throw Error("INVALID_BUFFER_STATE");
        }
      }
      const buf = this.buf;
      this.buf = Buffer.allocUnsafe(this.size);
      val.copy(this.buf, 0);
      buf.copy(this.buf, val.length);
      this.length += val.length;
    } else {
      const length = this.length++;
      if (length === this.size) {
        this.resize();
      }
      const buf = this.clone();
      this.buf[0] = val;
      buf.copy(this.buf, 1, 0, length);
    }
  }
  append(val) {
    const length = this.length++;
    if (length === this.size) {
      this.resize();
    }
    this.buf[length] = val;
  }
  clone() {
    return Buffer.from(this.buf.slice(0, this.length));
  }
  resize() {
    const length = this.length;
    this.size = this.size * 2;
    const buf = Buffer.allocUnsafe(this.size);
    this.buf.copy(buf, 0, 0, length);
    this.buf = buf;
  }
  toString(encoding) {
    if (encoding) {
      return this.buf.toString(encoding, 0, this.length);
    } else {
      return Uint8Array.prototype.slice.call(this.buf.slice(0, this.length));
    }
  }
  toJSON() {
    return this.toString("utf8");
  }
  reset() {
    this.length = 0;
  }
};
var ResizeableBuffer_default = ResizeableBuffer;

// node_modules/csv-parse/lib/api/init_state.js
var init_state = function(options) {
  const timchars = [
    // Basic Latin
    32,
    // [Space](https://www.fileformat.info/info/unicode/char/0020/index.htm)
    9,
    // [CHARACTER TABULATION (HT)](https://www.fileformat.info/info/unicode/char/0009/index.htm)
    10,
    // [LINE FEED (LF)](https://www.fileformat.info/info/unicode/char/000a/index.htm)
    13,
    // [CARRIAGE RETURN (CR)](https://www.fileformat.info/info/unicode/char/000d/index.htm)
    12,
    // [FORM FEED (FF)](https://www.fileformat.info/info/unicode/char/000c/index.htm)
    11,
    // [LINE TABULATION (VT)](https://www.fileformat.info/info/unicode/char/000b/index.htm)
    // Latin-1 Supplement
    160,
    // [NO-BREAK SPACE (NBSP)](https://www.fileformat.info/info/unicode/char/00a0/index.htm)
    // Ogham
    5760,
    // [OGHAM SPACE MARK](https://www.fileformat.info/info/unicode/char/1680/index.htm)
    // General Punctuation
    8192,
    // [EN QUAD](https://www.fileformat.info/info/unicode/char/2000/index.htm)
    8193,
    // [EM QUAD](https://www.fileformat.info/info/unicode/char/2001/index.htm)
    8194,
    // [EN SPACE](https://www.fileformat.info/info/unicode/char/2002/index.htm)
    8195,
    // [EM SPACE](https://www.fileformat.info/info/unicode/char/2003/index.htm)
    8196,
    // [THREE-PER-EM SPACE](https://www.fileformat.info/info/unicode/char/2004/index.htm)
    8197,
    // [FOUR-PER-EM SPACE](https://www.fileformat.info/info/unicode/char/2005/index.htm)
    8198,
    // [SIX-PER-EM SPACE](https://www.fileformat.info/info/unicode/char/2006/index.htm)
    8199,
    // [FIGURE SPACE](https://www.fileformat.info/info/unicode/char/2007/index.htm)
    8200,
    // [PUNCTUATION SPACE](https://www.fileformat.info/info/unicode/char/2008/index.htm)
    8201,
    // [THIN SPACE](https://www.fileformat.info/info/unicode/char/2009/index.htm)
    8202,
    // [HAIR SPACE](https://www.fileformat.info/info/unicode/char/200a/index.htm)
    8232,
    // [LINE SEPARATOR](https://www.fileformat.info/info/unicode/char/2028/index.htm)
    8233,
    // [PARAGRAPH SEPARATOR](https://www.fileformat.info/info/unicode/char/2029/index.htm)
    8239,
    // [NARROW NO-BREAK SPACE (NNBSP)](https://www.fileformat.info/info/unicode/char/202f/index.htm)
    8287,
    // [MEDIUM MATHEMATICAL SPACE (MMSP)](https://www.fileformat.info/info/unicode/char/205f/index.htm)
    12288,
    // [IDEOGRAPHIC SPACE](https://www.fileformat.info/info/unicode/char/3000/index.htm)
    65279
    // [ZERO WIDTH NO-BREAK SPACE (BOM)](https://www.fileformat.info/info/unicode/char/feff/index.htm)
  ].reduce((acc, codepoint) => {
    const encoded = Buffer.from(
      String.fromCharCode(codepoint),
      options.encoding
    );
    if (codepoint !== 63 && encoded.length === 1 && encoded[0] === 63) {
      return acc;
    }
    acc.push(encoded);
    return acc;
  }, []);
  const timcharFirstBytes = new Uint8Array(256);
  for (const t of timchars) timcharFirstBytes[t[0]] = 1;
  return {
    bomSkipped: false,
    bufBytesStart: 0,
    castField: options.cast_function,
    commenting: false,
    delimiterBufPrevious: void 0,
    delimiterDiscovered: false,
    // Current error encountered by a record
    error: void 0,
    enabled: options.from_line === 1,
    escaping: false,
    escapeIsQuote: Buffer.isBuffer(options.escape) && Buffer.isBuffer(options.quote) && Buffer.compare(options.escape, options.quote) === 0,
    // columns can be `false`, `true`, `Array`
    expectedRecordLength: Array.isArray(options.columns) ? options.columns.length : void 0,
    field: new ResizeableBuffer_default(20),
    firstLineToHeaders: options.cast_first_line_to_header,
    needMoreDataSize: Math.max(
      // Skip if the remaining buffer smaller than comment
      options.comment !== null ? options.comment.length : 0,
      ...options.delimiter ? options.delimiter.map((delimiter) => delimiter.length) : [],
      // Auto discovery of delimiter is limited to 1 character
      options.delimiter_auto ? 1 : 0,
      // Skip if the remaining buffer can be escape sequence
      options.quote !== null ? options.quote.length : 0,
      ...timchars.map((t) => t.length)
    ),
    previousBuf: void 0,
    quoting: false,
    stop: false,
    rawBuffer: new ResizeableBuffer_default(100),
    record: [],
    recordHasError: false,
    record_length: 0,
    recordDelimiterMaxLength: options.record_delimiter.length === 0 ? 0 : Math.max(...options.record_delimiter.map((v) => v.length)),
    trimChars: [
      Buffer.from(" ", options.encoding)[0],
      Buffer.from("	", options.encoding)[0]
    ],
    wasQuoting: false,
    wasRowDelimiter: false,
    timchars,
    timcharFirstBytes
  };
};

// node_modules/csv-parse/lib/utils/underscore.js
var underscore = function(str) {
  return str.replace(/([A-Z])/g, function(_, match) {
    return "_" + match.toLowerCase();
  });
};

// node_modules/csv-parse/lib/api/normalize_options.js
var normalize_options = function(opts) {
  const options = {};
  for (const opt in opts) {
    options[underscore(opt)] = opts[opt];
  }
  if (options.encoding === void 0 || options.encoding === true) {
    options.encoding = "utf8";
  } else if (options.encoding === null || options.encoding === false) {
    options.encoding = null;
  } else if (typeof options.encoding !== "string" && options.encoding !== null) {
    throw new CsvError(
      "CSV_INVALID_OPTION_ENCODING",
      [
        "Invalid option encoding:",
        "encoding must be a string or null to return a buffer,",
        `got ${JSON.stringify(options.encoding)}`
      ],
      options
    );
  }
  if (options.bom === void 0 || options.bom === null || options.bom === false) {
    options.bom = false;
  } else if (options.bom !== true) {
    throw new CsvError(
      "CSV_INVALID_OPTION_BOM",
      [
        "Invalid option bom:",
        "bom must be true,",
        `got ${JSON.stringify(options.bom)}`
      ],
      options
    );
  }
  options.cast_function = null;
  if (options.cast === void 0 || options.cast === null || options.cast === false || options.cast === "") {
    options.cast = void 0;
  } else if (typeof options.cast === "function") {
    options.cast_function = options.cast;
    options.cast = true;
  } else if (options.cast !== true) {
    throw new CsvError(
      "CSV_INVALID_OPTION_CAST",
      [
        "Invalid option cast:",
        "cast must be true or a function,",
        `got ${JSON.stringify(options.cast)}`
      ],
      options
    );
  }
  if (options.cast_date === void 0 || options.cast_date === null || options.cast_date === false || options.cast_date === "") {
    options.cast_date = false;
  } else if (options.cast_date === true) {
    options.cast_date = function(value) {
      const date = Date.parse(value);
      return !isNaN(date) ? new Date(date) : value;
    };
  } else if (typeof options.cast_date !== "function") {
    throw new CsvError(
      "CSV_INVALID_OPTION_CAST_DATE",
      [
        "Invalid option cast_date:",
        "cast_date must be true or a function,",
        `got ${JSON.stringify(options.cast_date)}`
      ],
      options
    );
  }
  options.cast_first_line_to_header = void 0;
  if (options.columns === true) {
    options.cast_first_line_to_header = void 0;
  } else if (typeof options.columns === "function") {
    options.cast_first_line_to_header = options.columns;
    options.columns = true;
  } else if (Array.isArray(options.columns)) {
    options.columns = normalize_columns_array(options.columns);
  } else if (options.columns === void 0 || options.columns === null || options.columns === false) {
    options.columns = false;
  } else {
    throw new CsvError(
      "CSV_INVALID_OPTION_COLUMNS",
      [
        "Invalid option columns:",
        "expect an array, a function or true,",
        `got ${JSON.stringify(options.columns)}`
      ],
      options
    );
  }
  if (options.group_columns_by_name === void 0 || options.group_columns_by_name === null || options.group_columns_by_name === false) {
    options.group_columns_by_name = false;
  } else if (options.group_columns_by_name !== true) {
    throw new CsvError(
      "CSV_INVALID_OPTION_GROUP_COLUMNS_BY_NAME",
      [
        "Invalid option group_columns_by_name:",
        "expect an boolean,",
        `got ${JSON.stringify(options.group_columns_by_name)}`
      ],
      options
    );
  } else if (options.columns === false) {
    throw new CsvError(
      "CSV_INVALID_OPTION_GROUP_COLUMNS_BY_NAME",
      [
        "Invalid option group_columns_by_name:",
        "the `columns` mode must be activated."
      ],
      options
    );
  }
  if (options.comment === void 0 || options.comment === null || options.comment === false || options.comment === "") {
    options.comment = null;
  } else {
    if (typeof options.comment === "string") {
      options.comment = Buffer.from(options.comment, options.encoding);
    }
    if (!Buffer.isBuffer(options.comment)) {
      throw new CsvError(
        "CSV_INVALID_OPTION_COMMENT",
        [
          "Invalid option comment:",
          "comment must be a buffer or a string,",
          `got ${JSON.stringify(options.comment)}`
        ],
        options
      );
    }
  }
  if (options.comment_no_infix === void 0 || options.comment_no_infix === null || options.comment_no_infix === false) {
    options.comment_no_infix = false;
  } else if (options.comment_no_infix !== true) {
    throw new CsvError(
      "CSV_INVALID_OPTION_COMMENT",
      [
        "Invalid option comment_no_infix:",
        "value must be a boolean,",
        `got ${JSON.stringify(options.comment_no_infix)}`
      ],
      options
    );
  }
  if (options.delimiter_auto === void 0 || options.delimiter_auto === null || options.delimiter_auto === false) {
    options.delimiter_auto = false;
  } else if (options.delimiter_auto === true) {
    options.delimiter_auto = {};
  } else if (!is_object(options.delimiter_auto)) {
    throw new CsvError(
      "CSV_INVALID_OPTION_DELIMITER_AUTO",
      [
        "Invalid option delimiter_auto:",
        "delimiter_auto must be a boolean or a configuration object,",
        `got ${JSON.stringify(options.delimiter_auto)}`
      ],
      options
    );
  }
  if (options.delimiter_auto) {
    if (options.delimiter_auto.preferred === void 0)
      options.delimiter_auto.preferred = {
        [",".charCodeAt(0)]: 1.8,
        ["	".charCodeAt(0)]: 1.8,
        [";".charCodeAt(0)]: 1.6,
        [" ".charCodeAt(0)]: 1.6,
        [":".charCodeAt(0)]: 1.5,
        [".".charCodeAt(0)]: 1.4,
        ["/".charCodeAt(0)]: 1.4
      };
    else if (!is_object(options.delimiter_auto.preferred)) {
      throw new CsvError(
        "CSV_INVALID_OPTION_DELIMITER_AUTO",
        [
          "Invalid option delimiter_auto:",
          "preferred must be an object,",
          `got ${JSON.stringify(options.delimiter_auto.preferred)}`
        ],
        options
      );
    }
    if (options.delimiter_auto.score === void 0)
      options.delimiter_auto.score = (info, options2) => {
        return (info.total - info.std) * (options2.preferred[info.char_code] || 1);
      };
    else if (typeof options.delimiter_auto.score !== "function") {
      throw new CsvError(
        "CSV_INVALID_OPTION_DELIMITER_AUTO",
        [
          "Invalid option delimiter_auto:",
          "score must be a function,",
          `got ${JSON.stringify(options.delimiter_auto.score)}`
        ],
        options
      );
    }
    if (options.delimiter_auto.size === void 0)
      options.delimiter_auto.size = 2048;
    else if (typeof options.delimiter_auto.size !== "number") {
      throw new CsvError(
        "CSV_INVALID_OPTION_DELIMITER_AUTO",
        [
          "Invalid option delimiter_auto:",
          "size must be a number,",
          `got ${JSON.stringify(options.delimiter_auto.size)}`
        ],
        options
      );
    }
  }
  const delimiter_json = JSON.stringify(options.delimiter);
  if (options.delimiter_auto !== false) {
    options.delimiter = [];
  }
  if (!Array.isArray(options.delimiter)) {
    if (options.delimiter === void 0 || options.delimiter === null || options.delimiter === false) {
      options.delimiter = Buffer.from(",", options.encoding);
    }
    options.delimiter = [options.delimiter];
  }
  options.delimiter = options.delimiter.map(function(delimiter) {
    if (typeof delimiter === "string") {
      delimiter = Buffer.from(delimiter, options.encoding);
    }
    if (!Buffer.isBuffer(delimiter) || delimiter.length === 0) {
      throw new CsvError(
        "CSV_INVALID_OPTION_DELIMITER",
        [
          "Invalid option delimiter:",
          "delimiter must be a non empty string or buffer or array of string|buffer,",
          `got ${delimiter_json}`
        ],
        options
      );
    }
    return delimiter;
  });
  if (options.escape === void 0 || options.escape === true) {
    options.escape = Buffer.from('"', options.encoding);
  } else if (typeof options.escape === "string") {
    options.escape = Buffer.from(options.escape, options.encoding);
  } else if (options.escape === null || options.escape === false) {
    options.escape = null;
  }
  if (options.escape !== null) {
    if (!Buffer.isBuffer(options.escape)) {
      throw new Error(
        `Invalid Option: escape must be a buffer, a string or a boolean, got ${JSON.stringify(options.escape)}`
      );
    }
  }
  if (options.from === void 0 || options.from === null) {
    options.from = 1;
  } else {
    if (typeof options.from === "string" && /\d+/.test(options.from)) {
      options.from = parseInt(options.from);
    }
    if (Number.isInteger(options.from)) {
      if (options.from < 0) {
        throw new Error(
          `Invalid Option: from must be a positive integer, got ${JSON.stringify(opts.from)}`
        );
      }
    } else {
      throw new Error(
        `Invalid Option: from must be an integer, got ${JSON.stringify(options.from)}`
      );
    }
  }
  if (options.from_line === void 0 || options.from_line === null) {
    options.from_line = 1;
  } else {
    if (typeof options.from_line === "string" && /\d+/.test(options.from_line)) {
      options.from_line = parseInt(options.from_line);
    }
    if (Number.isInteger(options.from_line)) {
      if (options.from_line <= 0) {
        throw new Error(
          `Invalid Option: from_line must be a positive integer greater than 0, got ${JSON.stringify(opts.from_line)}`
        );
      }
    } else {
      throw new Error(
        `Invalid Option: from_line must be an integer, got ${JSON.stringify(opts.from_line)}`
      );
    }
  }
  if (options.ignore_last_delimiters === void 0 || options.ignore_last_delimiters === null) {
    options.ignore_last_delimiters = false;
  } else if (typeof options.ignore_last_delimiters === "number") {
    options.ignore_last_delimiters = Math.floor(options.ignore_last_delimiters);
    if (options.ignore_last_delimiters === 0) {
      options.ignore_last_delimiters = false;
    }
  } else if (typeof options.ignore_last_delimiters !== "boolean") {
    throw new CsvError(
      "CSV_INVALID_OPTION_IGNORE_LAST_DELIMITERS",
      [
        "Invalid option `ignore_last_delimiters`:",
        "the value must be a boolean value or an integer,",
        `got ${JSON.stringify(options.ignore_last_delimiters)}`
      ],
      options
    );
  }
  if (options.ignore_last_delimiters === true && options.columns === false) {
    throw new CsvError(
      "CSV_IGNORE_LAST_DELIMITERS_REQUIRES_COLUMNS",
      [
        "The option `ignore_last_delimiters`",
        "requires the activation of the `columns` option"
      ],
      options
    );
  }
  if (options.info === void 0 || options.info === null || options.info === false) {
    options.info = false;
  } else if (options.info !== true) {
    throw new Error(
      `Invalid Option: info must be true, got ${JSON.stringify(options.info)}`
    );
  }
  if (options.max_record_size === void 0 || options.max_record_size === null || options.max_record_size === false) {
    options.max_record_size = 0;
  } else if (Number.isInteger(options.max_record_size) && options.max_record_size >= 0) {
  } else if (typeof options.max_record_size === "string" && /\d+/.test(options.max_record_size)) {
    options.max_record_size = parseInt(options.max_record_size);
  } else {
    throw new Error(
      `Invalid Option: max_record_size must be a positive integer, got ${JSON.stringify(options.max_record_size)}`
    );
  }
  if (options.objname === void 0 || options.objname === null || options.objname === false) {
    options.objname = void 0;
  } else if (Buffer.isBuffer(options.objname)) {
    if (options.objname.length === 0) {
      throw new Error(`Invalid Option: objname must be a non empty buffer`);
    }
    if (options.encoding === null) {
    } else {
      options.objname = options.objname.toString(options.encoding);
    }
  } else if (typeof options.objname === "string") {
    if (options.objname.length === 0) {
      throw new Error(`Invalid Option: objname must be a non empty string`);
    }
  } else if (typeof options.objname === "number") {
  } else {
    throw new Error(
      `Invalid Option: objname must be a string or a buffer, got ${options.objname}`
    );
  }
  if (options.objname !== void 0) {
    if (typeof options.objname === "number") {
      if (options.columns !== false) {
        throw Error(
          "Invalid Option: objname index cannot be combined with columns or be defined as a field"
        );
      }
    } else {
      if (options.columns === false) {
        throw Error(
          "Invalid Option: objname field must be combined with columns or be defined as an index"
        );
      }
    }
  }
  if (options.on_record === void 0 || options.on_record === null) {
    options.on_record = void 0;
  } else if (typeof options.on_record !== "function") {
    throw new CsvError(
      "CSV_INVALID_OPTION_ON_RECORD",
      [
        "Invalid option `on_record`:",
        "expect a function,",
        `got ${JSON.stringify(options.on_record)}`
      ],
      options
    );
  }
  if (options.on_skip !== void 0 && options.on_skip !== null && typeof options.on_skip !== "function") {
    throw new Error(
      `Invalid Option: on_skip must be a function, got ${JSON.stringify(options.on_skip)}`
    );
  }
  if (options.quote === null || options.quote === false || options.quote === "") {
    options.quote = null;
  } else {
    if (options.quote === void 0 || options.quote === true) {
      options.quote = Buffer.from('"', options.encoding);
    } else if (typeof options.quote === "string") {
      options.quote = Buffer.from(options.quote, options.encoding);
    }
    if (!Buffer.isBuffer(options.quote)) {
      throw new Error(
        `Invalid Option: quote must be a buffer or a string, got ${JSON.stringify(options.quote)}`
      );
    }
  }
  if (options.raw === void 0 || options.raw === null || options.raw === false) {
    options.raw = false;
  } else if (options.raw !== true) {
    throw new Error(
      `Invalid Option: raw must be true, got ${JSON.stringify(options.raw)}`
    );
  }
  if (options.record_delimiter === void 0) {
    options.record_delimiter = [];
  } else if (typeof options.record_delimiter === "string" || Buffer.isBuffer(options.record_delimiter)) {
    if (options.record_delimiter.length === 0) {
      throw new CsvError(
        "CSV_INVALID_OPTION_RECORD_DELIMITER",
        [
          "Invalid option `record_delimiter`:",
          "value must be a non empty string or buffer,",
          `got ${JSON.stringify(options.record_delimiter)}`
        ],
        options
      );
    }
    options.record_delimiter = [options.record_delimiter];
  } else if (!Array.isArray(options.record_delimiter)) {
    throw new CsvError(
      "CSV_INVALID_OPTION_RECORD_DELIMITER",
      [
        "Invalid option `record_delimiter`:",
        "value must be a string, a buffer or array of string|buffer,",
        `got ${JSON.stringify(options.record_delimiter)}`
      ],
      options
    );
  }
  options.record_delimiter = options.record_delimiter.map(function(rd, i) {
    if (typeof rd !== "string" && !Buffer.isBuffer(rd)) {
      throw new CsvError(
        "CSV_INVALID_OPTION_RECORD_DELIMITER",
        [
          "Invalid option `record_delimiter`:",
          "value must be a string, a buffer or array of string|buffer",
          `at index ${i},`,
          `got ${JSON.stringify(rd)}`
        ],
        options
      );
    } else if (rd.length === 0) {
      throw new CsvError(
        "CSV_INVALID_OPTION_RECORD_DELIMITER",
        [
          "Invalid option `record_delimiter`:",
          "value must be a non empty string or buffer",
          `at index ${i},`,
          `got ${JSON.stringify(rd)}`
        ],
        options
      );
    }
    if (typeof rd === "string") {
      rd = Buffer.from(rd, options.encoding);
    }
    return rd;
  });
  if (typeof options.relax_column_count === "boolean") {
  } else if (options.relax_column_count === void 0 || options.relax_column_count === null) {
    options.relax_column_count = false;
  } else {
    throw new Error(
      `Invalid Option: relax_column_count must be a boolean, got ${JSON.stringify(options.relax_column_count)}`
    );
  }
  if (typeof options.relax_column_count_less === "boolean") {
  } else if (options.relax_column_count_less === void 0 || options.relax_column_count_less === null) {
    options.relax_column_count_less = false;
  } else {
    throw new Error(
      `Invalid Option: relax_column_count_less must be a boolean, got ${JSON.stringify(options.relax_column_count_less)}`
    );
  }
  if (typeof options.relax_column_count_more === "boolean") {
  } else if (options.relax_column_count_more === void 0 || options.relax_column_count_more === null) {
    options.relax_column_count_more = false;
  } else {
    throw new Error(
      `Invalid Option: relax_column_count_more must be a boolean, got ${JSON.stringify(options.relax_column_count_more)}`
    );
  }
  if (typeof options.relax_quotes === "boolean") {
  } else if (options.relax_quotes === void 0 || options.relax_quotes === null) {
    options.relax_quotes = false;
  } else {
    throw new Error(
      `Invalid Option: relax_quotes must be a boolean, got ${JSON.stringify(options.relax_quotes)}`
    );
  }
  if (typeof options.skip_empty_lines === "boolean") {
  } else if (options.skip_empty_lines === void 0 || options.skip_empty_lines === null) {
    options.skip_empty_lines = false;
  } else {
    throw new Error(
      `Invalid Option: skip_empty_lines must be a boolean, got ${JSON.stringify(options.skip_empty_lines)}`
    );
  }
  if (typeof options.skip_records_with_empty_values === "boolean") {
  } else if (options.skip_records_with_empty_values === void 0 || options.skip_records_with_empty_values === null) {
    options.skip_records_with_empty_values = false;
  } else {
    throw new Error(
      `Invalid Option: skip_records_with_empty_values must be a boolean, got ${JSON.stringify(options.skip_records_with_empty_values)}`
    );
  }
  if (typeof options.skip_records_with_error === "boolean") {
  } else if (options.skip_records_with_error === void 0 || options.skip_records_with_error === null) {
    options.skip_records_with_error = false;
  } else {
    throw new Error(
      `Invalid Option: skip_records_with_error must be a boolean, got ${JSON.stringify(options.skip_records_with_error)}`
    );
  }
  if (options.rtrim === void 0 || options.rtrim === null || options.rtrim === false) {
    options.rtrim = false;
  } else if (options.rtrim !== true) {
    throw new Error(
      `Invalid Option: rtrim must be a boolean, got ${JSON.stringify(options.rtrim)}`
    );
  }
  if (options.ltrim === void 0 || options.ltrim === null || options.ltrim === false) {
    options.ltrim = false;
  } else if (options.ltrim !== true) {
    throw new Error(
      `Invalid Option: ltrim must be a boolean, got ${JSON.stringify(options.ltrim)}`
    );
  }
  if (options.trim === void 0 || options.trim === null || options.trim === false) {
    options.trim = false;
  } else if (options.trim !== true) {
    throw new Error(
      `Invalid Option: trim must be a boolean, got ${JSON.stringify(options.trim)}`
    );
  }
  if (options.trim === true && opts.ltrim !== false) {
    options.ltrim = true;
  } else if (options.ltrim !== true) {
    options.ltrim = false;
  }
  if (options.trim === true && opts.rtrim !== false) {
    options.rtrim = true;
  } else if (options.rtrim !== true) {
    options.rtrim = false;
  }
  if (options.to === void 0 || options.to === null) {
    options.to = -1;
  } else if (options.to !== -1) {
    if (typeof options.to === "string" && /\d+/.test(options.to)) {
      options.to = parseInt(options.to);
    }
    if (Number.isInteger(options.to)) {
      if (options.to <= 0) {
        throw new Error(
          `Invalid Option: to must be a positive integer greater than 0, got ${JSON.stringify(opts.to)}`
        );
      }
    } else {
      throw new Error(
        `Invalid Option: to must be an integer, got ${JSON.stringify(opts.to)}`
      );
    }
  }
  if (options.to_line === void 0 || options.to_line === null) {
    options.to_line = -1;
  } else if (options.to_line !== -1) {
    if (typeof options.to_line === "string" && /\d+/.test(options.to_line)) {
      options.to_line = parseInt(options.to_line);
    }
    if (Number.isInteger(options.to_line)) {
      if (options.to_line <= 0) {
        throw new Error(
          `Invalid Option: to_line must be a positive integer greater than 0, got ${JSON.stringify(opts.to_line)}`
        );
      }
    } else {
      throw new Error(
        `Invalid Option: to_line must be an integer, got ${JSON.stringify(opts.to_line)}`
      );
    }
  }
  return options;
};

// node_modules/csv-parse/lib/utils/delimiter_discover.js
var delimiter_discover = function(records, options) {
  if (!options) {
    ({ delimiter_auto: options } = normalize_options({ delimiter_auto: true }));
  }
  if (typeof records === "string") {
    records = Buffer.from(records);
  }
  if (Buffer.isBuffer(records)) {
    records = ((data) => {
      const records2 = [];
      const parser = transform({ delimiter: [] });
      const push = (record) => records2.push(record);
      const close = () => {
      };
      const error = parser.parse(data, true, push, close);
      if (error !== void 0) throw error;
      return records2;
    })(records);
  }
  const info = Array(127).fill().map(() => ({ lines: [] }));
  records.map(([record], line) => {
    for (let i = 0, l = record.length; i < l; i++) {
      const code = record.charCodeAt(i);
      if (info[code].lines[line] === void 0) info[code].lines[line] = 0;
      info[code].lines[line]++;
    }
  });
  info.map((info2, i) => {
    info2.char_code = i;
    info2.std = std(info2.lines);
    info2.total = info2.lines.reduce((acc, val) => acc + val, 0);
    info2.preferred = !!options.preferred[i];
    info2.score = options.score(info2, options);
  });
  const result2 = info.reduce(
    (acc, info2) => acc.score > info2.score ? acc : info2,
    {}
  );
  return String.fromCharCode(result2.char_code);
};
var std = function(array) {
  const n = array.length;
  if (n === 0) return 0;
  const mean = array.reduce((a, b) => a + b) / n;
  return Math.sqrt(
    array.map((x) => Math.pow(x - mean, 2)).reduce((a, b) => a + b) / n
  );
};

// node_modules/csv-parse/lib/api/index.js
var isRecordEmpty = function(record) {
  return record.every(
    (field) => field == null || field.toString && field.toString().trim() === ""
  );
};
var cr = 13;
var nl = 10;
var boms = {
  // Note, the following are equals:
  // Buffer.from("\ufeff")
  // Buffer.from([239, 187, 191])
  // Buffer.from('EFBBBF', 'hex')
  utf8: Buffer.from([239, 187, 191]),
  // Note, the following are equals:
  // Buffer.from "\ufeff", 'utf16le
  // Buffer.from([255, 254])
  utf16le: Buffer.from([255, 254])
};
var transform = function(original_options = {}) {
  const info = {
    bytes: 0,
    bytes_records: 0,
    comment_lines: 0,
    empty_lines: 0,
    invalid_field_length: 0,
    lines: 1,
    records: 0
  };
  const options = normalize_options(original_options);
  return {
    info,
    original_options,
    options,
    state: init_state(options),
    __needMoreData: function(i, bufLen, end) {
      if (end) return false;
      const { encoding, escape, quote } = this.options;
      const { quoting, needMoreDataSize, recordDelimiterMaxLength } = this.state;
      const numOfCharLeft = bufLen - i - 1;
      const requiredLength = Math.max(
        needMoreDataSize,
        // Skip if the remaining buffer smaller than record delimiter
        // If "record_delimiter" is yet to be discovered:
        // 1. It is equals to `[]` and "recordDelimiterMaxLength" equals `0`
        // 2. We set the length to windows line ending in the current encoding
        // Note, that encoding is known from user or bom discovery at that point
        // recordDelimiterMaxLength,
        recordDelimiterMaxLength === 0 ? Buffer.from("\r\n", encoding).length : recordDelimiterMaxLength,
        // Skip if remaining buffer can be an escaped quote
        quoting ? (escape === null ? 0 : escape.length) + quote.length : 0,
        // Skip if remaining buffer can be record delimiter following the closing quote
        quoting ? quote.length + recordDelimiterMaxLength : 0
      );
      return numOfCharLeft < requiredLength;
    },
    // Central parser implementation
    parse: function(nextBuf, end, push, close) {
      const {
        bom,
        comment_no_infix,
        delimiter_auto,
        encoding,
        from_line,
        ltrim,
        max_record_size,
        raw,
        relax_quotes,
        rtrim,
        skip_empty_lines,
        to,
        to_line
      } = this.options;
      let { comment, escape, quote, record_delimiter } = this.options;
      const {
        bomSkipped,
        delimiterDiscovered,
        delimiterBufPrevious,
        rawBuffer,
        escapeIsQuote
      } = this.state;
      if (!delimiterDiscovered && delimiter_auto) {
        let delimiterBuf;
        if (delimiterBufPrevious === void 0) {
          delimiterBuf = nextBuf;
        } else if (delimiterBufPrevious !== void 0 && nextBuf === void 0) {
          delimiterBuf = delimiterBufPrevious;
        } else {
          delimiterBuf = Buffer.concat([delimiterBufPrevious, nextBuf]);
        }
        nextBuf = void 0;
        if (end || delimiterBuf.length > delimiter_auto.size) {
          this.options.delimiter = [
            Buffer.from(
              delimiter_discover(delimiterBuf, this.options.delimiter_auto)
            )
          ];
          this.state.previousBuf = delimiterBuf;
          this.state.delimiterBufPrevious = void 0;
          this.state.delimiterDiscovered = true;
        } else {
          this.state.delimiterBufPrevious = delimiterBuf;
          return;
        }
      }
      const { previousBuf } = this.state;
      let buf;
      if (previousBuf === void 0) {
        if (nextBuf === void 0) {
          close();
          return;
        } else {
          buf = nextBuf;
        }
      } else if (previousBuf !== void 0 && nextBuf === void 0) {
        buf = previousBuf;
      } else {
        buf = Buffer.concat([previousBuf, nextBuf]);
      }
      if (bomSkipped === false) {
        if (bom === false) {
          this.state.bomSkipped = true;
        } else if (buf.length < 3) {
          if (end === false) {
            this.state.previousBuf = buf;
            return;
          }
        } else {
          for (const encoding2 in boms) {
            if (boms[encoding2].compare(buf, 0, boms[encoding2].length) === 0) {
              const bomLength = boms[encoding2].length;
              this.state.bufBytesStart += bomLength;
              buf = buf.slice(bomLength);
              const options2 = normalize_options({
                ...this.original_options,
                encoding: encoding2
              });
              for (const key in options2) {
                this.options[key] = options2[key];
              }
              ({ comment, escape, quote } = this.options);
              break;
            }
          }
          this.state.bomSkipped = true;
        }
      }
      const bufLen = buf.length;
      let pos;
      for (pos = 0; pos < bufLen; pos++) {
        if (this.__needMoreData(pos, bufLen, end)) {
          break;
        }
        if (this.state.wasRowDelimiter === true) {
          this.info.lines++;
          this.state.wasRowDelimiter = false;
        }
        if (to_line !== -1 && this.info.lines > to_line) {
          this.state.stop = true;
          close();
          return;
        }
        if (this.state.quoting === false && record_delimiter.length === 0) {
          const record_delimiterCount = this.__autoDiscoverRecordDelimiter(
            buf,
            pos
          );
          if (record_delimiterCount) {
            record_delimiter = this.options.record_delimiter;
          }
        }
        const chr = buf[pos];
        if (raw === true) {
          rawBuffer.append(chr);
        }
        if ((chr === cr || chr === nl) && this.state.wasRowDelimiter === false) {
          this.state.wasRowDelimiter = true;
        }
        if (this.state.escaping === true) {
          this.state.escaping = false;
        } else {
          if (escape !== null && this.state.quoting === true && this.__isEscape(buf, pos, chr) && pos + escape.length < bufLen) {
            if (escapeIsQuote) {
              if (this.__isQuote(buf, pos + escape.length)) {
                this.state.escaping = true;
                pos += escape.length - 1;
                continue;
              }
            } else {
              this.state.escaping = true;
              pos += escape.length - 1;
              continue;
            }
          }
          if (this.state.commenting === false && this.__isQuote(buf, pos)) {
            if (this.state.quoting === true) {
              const nextChr = buf[pos + quote.length];
              const isNextChrTrimable = rtrim && this.__isCharTrimable(buf, pos + quote.length);
              const isNextChrComment = comment !== null && this.__compareBytes(comment, buf, pos + quote.length, nextChr);
              const isNextChrDelimiter = this.__isDelimiter(
                buf,
                pos + quote.length,
                nextChr
              );
              const isNextChrRecordDelimiter = record_delimiter.length === 0 ? this.__autoDiscoverRecordDelimiter(buf, pos + quote.length) : this.__isRecordDelimiter(nextChr, buf, pos + quote.length);
              if (escape !== null && this.__isEscape(buf, pos, chr) && this.__isQuote(buf, pos + escape.length)) {
                pos += escape.length - 1;
              } else if (!nextChr || isNextChrDelimiter || isNextChrRecordDelimiter || isNextChrComment || isNextChrTrimable) {
                this.state.quoting = false;
                this.state.wasQuoting = true;
                pos += quote.length - 1;
                continue;
              } else if (relax_quotes === false) {
                const err = this.__error(
                  new CsvError(
                    "CSV_INVALID_CLOSING_QUOTE",
                    [
                      "Invalid Closing Quote:",
                      `got "${String.fromCharCode(nextChr)}"`,
                      `at line ${this.info.lines}`,
                      "instead of delimiter, record delimiter, trimable character",
                      "(if activated) or comment"
                    ],
                    this.options,
                    this.__infoField()
                  )
                );
                if (err !== void 0) return err;
              } else {
                this.state.quoting = false;
                this.state.wasQuoting = true;
                this.state.field.prepend(quote);
                pos += quote.length - 1;
              }
            } else {
              if (this.state.field.length !== 0) {
                if (relax_quotes === false) {
                  const info2 = this.__infoField();
                  const bom2 = Object.keys(boms).map(
                    (b) => boms[b].equals(this.state.field.toString()) ? b : false
                  ).filter(Boolean)[0];
                  const err = this.__error(
                    new CsvError(
                      "INVALID_OPENING_QUOTE",
                      [
                        "Invalid Opening Quote:",
                        `a quote is found on field ${JSON.stringify(info2.column)} at line ${info2.lines}, value is ${JSON.stringify(this.state.field.toString(encoding))}`,
                        bom2 ? `(${bom2} bom)` : void 0
                      ],
                      this.options,
                      info2,
                      {
                        field: this.state.field
                      }
                    )
                  );
                  if (err !== void 0) return err;
                }
              } else {
                this.state.quoting = true;
                pos += quote.length - 1;
                continue;
              }
            }
          }
          if (this.state.quoting === false) {
            const recordDelimiterLength = this.__isRecordDelimiter(
              chr,
              buf,
              pos
            );
            if (recordDelimiterLength !== 0) {
              const skipCommentLine = this.state.commenting && this.state.wasQuoting === false && this.state.record.length === 0 && this.state.field.length === 0;
              if (skipCommentLine) {
                this.info.comment_lines++;
              } else {
                if (this.state.enabled === false && this.info.lines + (this.state.wasRowDelimiter === true ? 1 : 0) >= from_line) {
                  this.state.enabled = true;
                  this.__resetField();
                  this.__resetRecord();
                  pos += recordDelimiterLength - 1;
                  continue;
                }
                if (skip_empty_lines === true && this.state.wasQuoting === false && this.state.record.length === 0 && this.state.field.length === 0) {
                  this.info.empty_lines++;
                  pos += recordDelimiterLength - 1;
                  continue;
                }
                this.info.bytes = this.state.bufBytesStart + pos;
                const errField = this.__onField();
                if (errField !== void 0) return errField;
                this.info.bytes = this.state.bufBytesStart + pos + recordDelimiterLength;
                const errRecord = this.__onRecord(push);
                if (errRecord !== void 0) return errRecord;
                if (to !== -1 && this.info.records >= to) {
                  this.state.stop = true;
                  close();
                  return;
                }
              }
              this.state.commenting = false;
              pos += recordDelimiterLength - 1;
              continue;
            }
            if (this.state.commenting) {
              continue;
            }
            if (comment !== null && (comment_no_infix === false || this.state.record.length === 0 && this.state.field.length === 0)) {
              const commentCount = this.__compareBytes(comment, buf, pos, chr);
              if (commentCount !== 0) {
                this.state.commenting = true;
                continue;
              }
            }
            const delimiterLength = this.__isDelimiter(buf, pos, chr);
            if (delimiterLength !== 0) {
              this.info.bytes = this.state.bufBytesStart + pos;
              const errField = this.__onField();
              if (errField !== void 0) return errField;
              pos += delimiterLength - 1;
              continue;
            }
          }
        }
        if (this.state.commenting === false) {
          if (max_record_size !== 0 && this.state.record_length + this.state.field.length > max_record_size) {
            return this.__error(
              new CsvError(
                "CSV_MAX_RECORD_SIZE",
                [
                  "Max Record Size:",
                  "record exceed the maximum number of tolerated bytes",
                  `of ${max_record_size}`,
                  `at line ${this.info.lines}`
                ],
                this.options,
                this.__infoField()
              )
            );
          }
        }
        const lappend = ltrim === false || this.state.quoting === true || this.state.field.length !== 0 || !this.__isCharTrimable(buf, pos);
        const rappend = rtrim === false || this.state.wasQuoting === false;
        if (lappend === true && rappend === true) {
          this.state.field.append(chr);
        } else if (rtrim === true && !this.__isCharTrimable(buf, pos)) {
          return this.__error(
            new CsvError(
              "CSV_NON_TRIMABLE_CHAR_AFTER_CLOSING_QUOTE",
              [
                "Invalid Closing Quote:",
                "found non trimable byte after quote",
                `at line ${this.info.lines}`
              ],
              this.options,
              this.__infoField()
            )
          );
        } else {
          if (lappend === false) {
            pos += this.__isCharTrimable(buf, pos) - 1;
          }
          continue;
        }
      }
      if (end === true) {
        if (this.state.quoting === true) {
          const err = this.__error(
            new CsvError(
              "CSV_QUOTE_NOT_CLOSED",
              [
                "Quote Not Closed:",
                `the parsing is finished with an opening quote at line ${this.info.lines}`
              ],
              this.options,
              this.__infoField()
            )
          );
          if (err !== void 0) return err;
        } else {
          if (this.state.wasQuoting === true || this.state.record.length !== 0 || this.state.field.length !== 0) {
            this.info.bytes = this.state.bufBytesStart + pos;
            const errField = this.__onField();
            if (errField !== void 0) return errField;
            const errRecord = this.__onRecord(push);
            if (errRecord !== void 0) return errRecord;
          } else if (this.state.wasRowDelimiter === true) {
            this.info.empty_lines++;
          } else if (this.state.commenting === true) {
            this.info.comment_lines++;
          }
        }
      } else {
        this.state.bufBytesStart += pos;
        this.state.previousBuf = buf.slice(pos);
      }
      if (this.state.wasRowDelimiter === true) {
        this.info.lines++;
        this.state.wasRowDelimiter = false;
      }
    },
    __onRecord: function(push) {
      const {
        columns,
        group_columns_by_name,
        encoding,
        info: info2,
        from,
        relax_column_count,
        relax_column_count_less,
        relax_column_count_more,
        raw,
        skip_records_with_empty_values
      } = this.options;
      const { enabled, record } = this.state;
      if (enabled === false) {
        return this.__resetRecord();
      }
      const recordLength = record.length;
      if (columns === true) {
        if (skip_records_with_empty_values === true && isRecordEmpty(record)) {
          this.__resetRecord();
          return;
        }
        return this.__firstLineToColumns(record);
      }
      if (columns === false && this.info.records === 0) {
        this.state.expectedRecordLength = recordLength;
      }
      if (recordLength !== this.state.expectedRecordLength) {
        const err = columns === false ? new CsvError(
          "CSV_RECORD_INCONSISTENT_FIELDS_LENGTH",
          [
            "Invalid Record Length:",
            `expect ${this.state.expectedRecordLength},`,
            `got ${recordLength} on line ${this.info.lines}`
          ],
          this.options,
          this.__infoField(),
          {
            record
          }
        ) : new CsvError(
          "CSV_RECORD_INCONSISTENT_COLUMNS",
          [
            "Invalid Record Length:",
            `columns length is ${columns.length},`,
            // rename columns
            `got ${recordLength} on line ${this.info.lines}`
          ],
          this.options,
          this.__infoField(),
          {
            record
          }
        );
        if (relax_column_count === true || relax_column_count_less === true && recordLength < this.state.expectedRecordLength || relax_column_count_more === true && recordLength > this.state.expectedRecordLength) {
          this.info.invalid_field_length++;
          this.state.error = err;
        } else {
          const finalErr = this.__error(err);
          if (finalErr) return finalErr;
        }
      }
      if (skip_records_with_empty_values === true && isRecordEmpty(record)) {
        this.__resetRecord();
        return;
      }
      if (this.state.recordHasError === true) {
        this.__resetRecord();
        this.state.recordHasError = false;
        return;
      }
      this.info.records++;
      if (from === 1 || this.info.records >= from) {
        const { objname } = this.options;
        if (columns !== false) {
          const obj = {};
          for (let i = 0, l = record.length; i < l; i++) {
            if (columns[i] === void 0 || columns[i].disabled) continue;
            if (group_columns_by_name === true && Object.hasOwn(obj, columns[i].name)) {
              if (Array.isArray(obj[columns[i].name])) {
                obj[columns[i].name] = obj[columns[i].name].concat(record[i]);
              } else {
                obj[columns[i].name] = [obj[columns[i].name], record[i]];
              }
            } else {
              Object.defineProperty(obj, columns[i].name, {
                value: record[i],
                enumerable: true,
                writable: true,
                configurable: true
              });
            }
          }
          if (raw === true || info2 === true) {
            const extRecord = Object.assign(
              { record: obj },
              raw === true ? { raw: this.state.rawBuffer.toString(encoding) } : {},
              info2 === true ? { info: this.__infoRecord() } : {}
            );
            const err = this.__push(
              objname === void 0 ? extRecord : [obj[objname], extRecord],
              push
            );
            if (err) {
              return err;
            }
          } else {
            const err = this.__push(
              objname === void 0 ? obj : [obj[objname], obj],
              push
            );
            if (err) {
              return err;
            }
          }
        } else {
          if (raw === true || info2 === true) {
            const extRecord = Object.assign(
              { record },
              raw === true ? { raw: this.state.rawBuffer.toString(encoding) } : {},
              info2 === true ? { info: this.__infoRecord() } : {}
            );
            const err = this.__push(
              objname === void 0 ? extRecord : [record[objname], extRecord],
              push
            );
            if (err) {
              return err;
            }
          } else {
            const err = this.__push(
              objname === void 0 ? record : [record[objname], record],
              push
            );
            if (err) {
              return err;
            }
          }
        }
      }
      this.__resetRecord();
    },
    __firstLineToColumns: function(record) {
      const { firstLineToHeaders } = this.state;
      try {
        const headers = firstLineToHeaders === void 0 ? record : firstLineToHeaders.call(null, record);
        if (!Array.isArray(headers)) {
          return this.__error(
            new CsvError(
              "CSV_INVALID_COLUMN_MAPPING",
              [
                "Invalid Column Mapping:",
                "expect an array from column function,",
                `got ${JSON.stringify(headers)}`
              ],
              this.options,
              this.__infoField(),
              {
                headers
              }
            )
          );
        }
        const normalizedHeaders = normalize_columns_array(headers);
        this.state.expectedRecordLength = normalizedHeaders.length;
        this.options.columns = normalizedHeaders;
        this.__resetRecord();
        return;
      } catch (err) {
        return err;
      }
    },
    __resetRecord: function() {
      if (this.options.raw === true) {
        this.state.rawBuffer.reset();
      }
      this.state.error = void 0;
      this.state.record = [];
      this.state.record_length = 0;
    },
    __onField: function() {
      const { cast, encoding, rtrim, max_record_size } = this.options;
      const { enabled, wasQuoting } = this.state;
      if (enabled === false) {
        return this.__resetField();
      }
      let field = this.state.field.toString(encoding);
      if (rtrim === true && wasQuoting === false) {
        field = field.trimRight();
      }
      if (cast === true) {
        const [err, f] = this.__cast(field);
        if (err !== void 0) return err;
        field = f;
      }
      this.state.record.push(field);
      if (max_record_size !== 0 && typeof field === "string") {
        this.state.record_length += field.length;
      }
      this.__resetField();
    },
    __resetField: function() {
      this.state.field.reset();
      this.state.wasQuoting = false;
    },
    __push: function(record, push) {
      const { on_record } = this.options;
      if (on_record !== void 0) {
        const info2 = this.__infoRecord();
        try {
          record = on_record.call(null, record, info2);
        } catch (err) {
          return err;
        }
        if (record === void 0 || record === null) {
          return;
        }
      }
      this.info.bytes_records += this.info.bytes;
      push(record);
    },
    // Return a tuple with the error and the casted value
    __cast: function(field) {
      const { columns, relax_column_count } = this.options;
      const isColumns = Array.isArray(columns);
      if (isColumns === true && relax_column_count && this.options.columns.length <= this.state.record.length) {
        return [void 0, void 0];
      }
      if (this.state.castField !== null) {
        try {
          const info2 = this.__infoField();
          return [void 0, this.state.castField.call(null, field, info2)];
        } catch (err) {
          return [err];
        }
      }
      if (this.__isFloat(field)) {
        return [void 0, parseFloat(field)];
      } else if (this.options.cast_date !== false) {
        const info2 = this.__infoField();
        return [void 0, this.options.cast_date.call(null, field, info2)];
      }
      return [void 0, field];
    },
    __compareBytes: function(sourceBuf, targetBuf, targetPos, firstByte) {
      if (sourceBuf[0] !== firstByte) return 0;
      const sourceLength = sourceBuf.length;
      for (let i = 1; i < sourceLength; i++) {
        if (sourceBuf[i] !== targetBuf[targetPos + i]) return 0;
      }
      return sourceLength;
    },
    // Helper to test if a character is trimable
    __isCharTrimable: function(buf, pos) {
      const { timchars, timcharFirstBytes } = this.state;
      const first = buf[pos];
      if (first === void 0 || timcharFirstBytes[first] === 0) return 0;
      loop1: for (let i = 0; i < timchars.length; i++) {
        const timchar = timchars[i];
        for (let j = 0; j < timchar.length; j++) {
          if (timchar[j] !== buf[pos + j]) continue loop1;
        }
        return timchar.length;
      }
      return 0;
    },
    __isDelimiter: function(buf, pos, chr) {
      const { delimiter, ignore_last_delimiters } = this.options;
      if (ignore_last_delimiters === true && this.state.record.length === this.options.columns.length - 1) {
        return 0;
      } else if (ignore_last_delimiters !== false && typeof ignore_last_delimiters === "number" && this.state.record.length === ignore_last_delimiters - 1) {
        return 0;
      }
      loop1: for (let i = 0; i < delimiter.length; i++) {
        const del = delimiter[i];
        if (del[0] === chr) {
          for (let j = 1; j < del.length; j++) {
            if (del[j] !== buf[pos + j]) continue loop1;
          }
          return del.length;
        }
      }
      return 0;
    },
    __isEscape: function(buf, pos, chr) {
      const { escape } = this.options;
      if (escape === null) return false;
      const l = escape.length;
      if (escape[0] === chr) {
        for (let i = 0; i < l; i++) {
          if (escape[i] !== buf[pos + i]) {
            return false;
          }
        }
        return true;
      }
      return false;
    },
    __isFloat: function(value) {
      return value - parseFloat(value) + 1 >= 0;
    },
    // Keep it in case we implement the `cast_int` option
    // __isInt(value){
    //   // return Number.isInteger(parseInt(value))
    //   // return !isNaN( parseInt( obj ) );
    //   return /^(\-|\+)?[1-9][0-9]*$/.test(value)
    // }
    __isQuote: function(buf, pos) {
      const { quote } = this.options;
      if (quote === null) return false;
      const l = quote.length;
      for (let i = 0; i < l; i++) {
        if (quote[i] !== buf[pos + i]) {
          return false;
        }
      }
      return true;
    },
    __isRecordDelimiter: function(chr, buf, pos) {
      const { record_delimiter } = this.options;
      const recordDelimiterLength = record_delimiter.length;
      loop1: for (let i = 0; i < recordDelimiterLength; i++) {
        const rd = record_delimiter[i];
        const rdLength = rd.length;
        if (rd[0] !== chr) {
          continue;
        }
        for (let j = 1; j < rdLength; j++) {
          if (rd[j] !== buf[pos + j]) {
            continue loop1;
          }
        }
        return rd.length;
      }
      return 0;
    },
    __autoDiscoverRecordDelimiter: function(buf, pos) {
      const { encoding } = this.options;
      const rds = [
        // Important, the windows line ending must be before mac os 9
        Buffer.from("\r\n", encoding),
        Buffer.from("\n", encoding),
        Buffer.from("\r", encoding)
      ];
      loop: for (let i = 0; i < rds.length; i++) {
        const l = rds[i].length;
        for (let j = 0; j < l; j++) {
          if (rds[i][j] !== buf[pos + j]) {
            continue loop;
          }
        }
        this.options.record_delimiter.push(rds[i]);
        this.state.recordDelimiterMaxLength = rds[i].length;
        return rds[i].length;
      }
      return 0;
    },
    __error: function(msg) {
      const { encoding, raw, skip_records_with_error } = this.options;
      const err = typeof msg === "string" ? new Error(msg) : msg;
      if (skip_records_with_error) {
        this.state.recordHasError = true;
        if (this.options.on_skip !== void 0) {
          try {
            this.options.on_skip(
              err,
              raw ? this.state.rawBuffer.toString(encoding) : void 0
            );
          } catch (err2) {
            return err2;
          }
        }
        return void 0;
      } else {
        return err;
      }
    },
    __infoDataSet: function() {
      return {
        ...this.info,
        columns: this.options.columns
      };
    },
    __infoRecord: function() {
      const { columns, raw, encoding } = this.options;
      return {
        ...this.__infoDataSet(),
        bytes_records: this.info.bytes,
        error: this.state.error,
        header: columns === true,
        index: this.state.record.length,
        raw: raw ? this.state.rawBuffer.toString(encoding) : void 0
      };
    },
    __infoField: function() {
      const { columns } = this.options;
      const isColumns = Array.isArray(columns);
      const bytes_records = this.info.bytes_records;
      return {
        ...this.__infoRecord(),
        bytes_records,
        column: isColumns === true ? columns.length > this.state.record.length ? columns[this.state.record.length].name : null : this.state.record.length,
        quoting: this.state.wasQuoting
      };
    }
  };
};

// node_modules/csv-parse/lib/sync.js
var parse = function(data, opts = {}) {
  if (typeof data === "string") {
    data = Buffer.from(data);
  }
  const records = opts && opts.objname ? /* @__PURE__ */ Object.create(null) : [];
  const parser = transform(opts);
  const push = (record) => {
    if (parser.options.objname === void 0) records.push(record);
    else {
      records[record[0]] = record[1];
    }
  };
  const close = () => {
  };
  const error = parser.parse(data, true, push, close);
  if (error !== void 0) throw error;
  return records;
};

// src/connectors/ons.ts
function assertOnsLicense(catalog) {
  const license = catalog?.result;
  if (license?.license_id !== "cc-by" || typeof license.license_url !== "string" || !/^https?:\/\/(?:www\.)?opendefinition\.org\/licenses\/cc-by\/?$/.test(license.license_url)) throw Error("Licencia ONS no verificada; no se publica el corte.");
}
async function ingestOns(t, start, end) {
  const catalog = JSON.parse(
    (await t.get(
      "ons-catalog.json",
      "https://dados.ons.org.br/api/3/action/package_show?id=dados-hidrologicos-res"
    )).body
  );
  if (!catalog.success || !Array.isArray(catalog.result?.resources))
    throw Error("Cat\xE1logo ONS inv\xE1lido");
  const years = Array.from(
    { length: Number(end.slice(0, 4)) - Number(start.slice(0, 4)) + 1 },
    (_, i) => Number(start.slice(0, 4)) + i
  );
  const results = [];
  for (const year of years) {
    const resource = catalog.result.resources.find(
      (r) => r.name.includes(String(year)) && r.format.toUpperCase() === "CSV"
    );
    if (!resource || typeof resource.url !== "string" || !resource.url.startsWith("https://"))
      throw Error(`CSV ONS ${year} no disponible`);
    const { body, record } = await t.get(`ons-${year}.csv`, resource.url);
    const rows2 = parse(body, {
      columns: true,
      delimiter: ";",
      bom: true,
      skip_empty_lines: true
    });
    for (const r of rows2) {
      if (!r.din_instante || !r.nom_reservatorio)
        throw Error("Columnas ONS ausentes");
      if (r.din_instante < start || r.din_instante >= end || !r.nom_reservatorio.toUpperCase().includes("ITAIPU"))
        continue;
      results.push({
        dam_id: r.id_reservatorio,
        dam_name: r.nom_reservatorio,
        date: r.din_instante,
        temporal_resolution: "daily",
        inflow_m3_s: numberOrNull(r.val_vazaoafluente),
        outflow_m3_s: numberOrNull(r.val_vazaodefluente),
        turbined_m3_s: numberOrNull(r.val_vazaoturbinada),
        spilled_m3_s: numberOrNull(r.val_vazaovertida),
        reservoir_level_m: numberOrNull(r.val_nivelmontante),
        kind: "observation",
        quality: "ONS_verified_daily;not_gate_operation_time",
        source: resource.url,
        published_at: null,
        ingested_at: record.ingested_at,
        raw_file: record.path
      });
    }
  }
  const unique = /* @__PURE__ */ new Map();
  for (const r of results) {
    const key = r.dam_id + "|" + r.date;
    if (unique.has(key)) throw Error("Duplicado ONS");
    unique.set(key, r);
  }
  return [...unique.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// config/yacyreta.json
var yacyreta_default = [
  { series_id: 26684, station_id: 87, name: "Yacyret\xE1 afluente", field: "inflow_m3_s" },
  { series_id: 26685, station_id: 88, name: "Yacyret\xE1 efluente", field: "outflow_m3_s" }
];

// src/connectors/yacyreta.ts
var base2 = "https://alerta.ina.gob.ar/a5";
function object2(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Objeto Yacyret\xE1 inv\xE1lido");
  return value;
}
function timestamp3(value) {
  if (typeof value !== "string" || !isDay(value.slice(0, 10)) || !/(Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value)))
    throw Error("Fecha Yacyret\xE1 sin zona v\xE1lida");
  return new Date(value).toISOString();
}
function normalizeYacyretaDaily(catalog, acquisitions, start, end, acquiredAt) {
  if (!isDay(start) || !isDay(end) || start >= end)
    throw Error("Intervalo Yacyret\xE1 inv\xE1lido");
  const acquired = Date.parse(timestamp3(acquiredAt));
  const days = /* @__PURE__ */ new Map();
  for (const spec of yacyreta_default) {
    const s = object2(catalog.find((s2) => object2(s2).id === spec.series_id));
    const station = object2(s.estacion), variable = object2(s.var), procedure = object2(s.procedimiento), units = object2(s.unidades), support = object2(variable.timeSupport);
    if (station.id !== spec.station_id || station.nombre !== spec.name || station.tabla !== "alturas_prefe" || variable.id !== 40 || support.days !== 1 || procedure.id !== 1 || units.id !== 10 || units.abrev !== "m^3/s") throw Error(`Metadatos de media diaria cambiaron: ${spec.name}`);
    const a = acquisitions.find((a2) => a2.series_id === spec.series_id);
    if (!a || !Array.isArray(a.body)) throw Error(`Sin filas Yacyret\xE1 ${spec.series_id}`);
    const expectedURL = `${base2}/obs/puntual/series/${spec.series_id}/observaciones?timestart=${start}&timeend=${end}&format=json`;
    if (a.record.url !== expectedURL) throw Error("Procedencia Yacyret\xE1 incorrecta");
    const field = spec.field;
    for (const value of a.body) {
      const row = object2(value);
      if (row.series_id !== spec.series_id) throw Error("Serie de caudal incorrecta");
      const observed = timestamp3(row.timestart), periodEnd = timestamp3(row.timeend);
      if (Date.parse(periodEnd) - Date.parse(observed) !== 864e5 || observed.slice(11) !== "03:00:00.000Z")
        throw Error("La media diaria no tiene el intervalo argentino esperado");
      const day = observed.slice(0, 10);
      if (day < start || day >= end || Date.parse(periodEnd) > acquired) continue;
      const flow = numberOrNull(row.valor);
      if (flow === null || flow === -999) continue;
      if (flow < 0 || flow > 3e5) throw Error("Caudal Yacyret\xE1 fuera de rango");
      let result2 = days.get(day);
      if (!result2) {
        result2 = {
          dam_id: "ina:yacyreta",
          dam_name: "YACYRET\xC1",
          date: day,
          temporal_resolution: "daily",
          inflow_m3_s: null,
          outflow_m3_s: null,
          turbined_m3_s: null,
          spilled_m3_s: null,
          reservoir_level_m: null,
          kind: "observation",
          quality: "INA_reported_daily_mean;source_quality_unverified;inflow_outflow_only",
          source: a.record.url,
          published_at: null,
          ingested_at: a.record.ingested_at,
          raw_file: a.record.path,
          provenance: {}
        };
        days.set(day, result2);
      }
      if (result2[field] !== null && result2[field] !== flow)
        throw Error("Media diaria Yacyret\xE1 duplicada contradictoria");
      result2[field] = flow;
      result2.provenance[field] = {
        series_id: String(spec.series_id),
        station_id: String(spec.station_id),
        source: a.record.url,
        observed_at: observed,
        period_end: periodEnd,
        source_updated_at: row.timeupdate == null ? null : timestamp3(row.timeupdate),
        raw_file: a.record.path
      };
    }
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}
async function ingestYacyreta(t, start, end, catalog) {
  const acquisitions = [];
  for (const spec of yacyreta_default) {
    const url = `${base2}/obs/puntual/series/${spec.series_id}/observaciones?timestart=${start}&timeend=${end}&format=json`;
    const { body, record } = await t.get(`ina-${spec.series_id}-${start}-${end}.json`, url);
    acquisitions.push({ series_id: spec.series_id, body: JSON.parse(body), record });
  }
  const rows2 = normalizeYacyretaDaily(catalog, acquisitions, start, end, t.acquiredAt);
  if (!rows2.length) throw Error("Yacyret\xE1 no devolvi\xF3 medias diarias; no se promueve un corte incompleto");
  return rows2;
}

// src/storage.ts
import { readFile as readFile2, writeFile as writeFile3, mkdir as mkdir3, rename, rm } from "node:fs/promises";
import { createHash as createHash3 } from "node:crypto";
function csv(records, headers) {
  const rows2 = records;
  return [
    headers,
    ...rows2.map(
      (r) => headers.map(
        (h) => r[h] == null ? "" : typeof r[h] === "object" ? JSON.stringify(r[h]) : String(r[h])
      )
    )
  ].map(
    (row) => row.map((v) => '"' + String(v).replaceAll('"', '""') + '"').join(",")
  ).join("\n") + "\n";
}
async function snapshotRoot(base3 = "data") {
  try {
    const p = JSON.parse(await readFile2(`${base3}/current.json`, "utf8"));
    if (typeof p.root !== "string" || !/^[a-f0-9]{16}$/.test(p.root.split("/").at(-1) ?? "") || p.root !== `${base3}/snapshots/${p.root.split("/").at(-1)}`)
      throw Error("Puntero inv\xE1lido");
    return p.root;
  } catch (e) {
    if (e.code === "ENOENT") return base3;
    throw e;
  }
}
async function loadDataset(base3 = "data") {
  return (await loadSnapshot(base3)).dataset;
}
async function loadSnapshot(base3 = "data") {
  const root = await snapshotRoot(base3);
  const dataset2 = JSON.parse(
    await readFile2(`${root}/processed/dataset.json`, "utf8")
  );
  return { root, dataset: dataset2 };
}
async function publishSnapshot(dataset2, report2, manifest, sources, base3 = "data") {
  const body = JSON.stringify(dataset2);
  const files = {
    stations: {
      rows: dataset2.stations,
      headers: [
        "id",
        "name",
        "river",
        "country",
        "region",
        "longitude",
        "latitude",
        "external_id",
        "source",
        "gauge_zero",
        "alert",
        "evacuation"
      ]
    },
    water_levels: {
      rows: dataset2.measurements,
      headers: [
        "station_id",
        "series_id",
        "observed_at",
        "value",
        "unit",
        "kind",
        "source",
        "source_updated_at",
        "published_at",
        "ingested_at",
        "quality",
        "raw_file",
        "trend_m_per_day",
        "status"
      ]
    },
    discharges: {
      rows: dataset2.discharges,
      headers: [
        "dam_id",
        "dam_name",
        "date",
        "temporal_resolution",
        "inflow_m3_s",
        "outflow_m3_s",
        "turbined_m3_s",
        "spilled_m3_s",
        "reservoir_level_m",
        "kind",
        "quality",
        "source",
        "published_at",
        "ingested_at",
        "raw_file",
        "provenance"
      ]
    },
    dam_events: {
      rows: dataset2.events,
      headers: [
        "dam_id",
        "event_at",
        "operation",
        "official_statement_url",
        "confidence"
      ]
    },
    thresholds: {
      rows: dataset2.stations.flatMap(
        (s) => [
          { type: "alert", value: s.alert },
          { type: "evacuation", value: s.evacuation }
        ].filter((x) => x.value !== null).map((x) => ({
          station_id: s.id,
          ...x,
          unit: "m",
          valid_from: null,
          valid_to: null,
          source: s.source,
          quality: "validity_period_unknown"
        }))
      ),
      headers: [
        "station_id",
        "type",
        "value",
        "unit",
        "valid_from",
        "valid_to",
        "source",
        "quality"
      ]
    }
  };
  const contents = {
    "processed/dataset.json": body,
    "processed/report.json": JSON.stringify(report2, null, 2),
    "processed/manifest.json": JSON.stringify(manifest, null, 2),
    "exports/sources.csv": sources
  };
  for (const [name, { rows: rows2, headers }] of Object.entries(files))
    contents[`exports/${name}.csv`] = csv(rows2, headers);
  if (Object.values(contents).some((v) => typeof v !== "string"))
    throw Error("Contenido de snapshot inv\xE1lido");
  const id = createHash3("sha256").update(JSON.stringify(contents)).digest("hex").slice(0, 16);
  const root = `${base3}/snapshots/${id}`, staging = `${base3}/snapshots/.stage-${id}-${process.pid}`;
  await mkdir3(`${staging}/processed`, { recursive: true });
  await mkdir3(`${staging}/exports`, { recursive: true });
  try {
    for (const [path, content] of Object.entries(contents))
      await writeFile3(`${staging}/${path}`, content);
    try {
      await rename(staging, root);
    } catch (e) {
      if (!["EEXIST", "ENOTEMPTY"].includes(
        e.code ?? ""
      ))
        throw e;
      for (const [path, content] of Object.entries(contents))
        if (await readFile2(`${root}/${path}`, "utf8") !== content)
          throw Error("Snapshot existente alterado");
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  await writeFile3(
    `${base3}/current.json.tmp`,
    JSON.stringify({ version: 1, root, id }, null, 2)
  );
  await rename(`${base3}/current.json.tmp`, `${base3}/current.json`);
  return root;
}
async function lockIngest(base3 = "data") {
  await mkdir3(base3, { recursive: true });
  try {
    await mkdir3(`${base3}/.ingest-lock`);
  } catch (e) {
    if (e.code === "EEXIST")
      throw Error(
        `Otra ingesta est\xE1 activa o qued\xF3 un lock tras interrupci\xF3n. Verific\xE1 los procesos antes de eliminar ${base3}/.ingest-lock.`
      );
    throw e;
  }
  return async () => rm(`${base3}/.ingest-lock`, { recursive: true, force: true });
}

// src/publication.ts
function publicYacyreta(row) {
  if (row.dam_id !== "ina:yacyreta" || row.dam_name !== "YACYRET\xC1" || row.kind !== "observation" || row.temporal_resolution !== "daily" || !isDay(row.date) || !row.quality.split(";").includes("INA_reported_daily_mean") || row.turbined_m3_s !== null || row.spilled_m3_s !== null || row.reservoir_level_m !== null || row.inflow_m3_s === null && row.outflow_m3_s === null) return false;
  return yacyreta_default.every((spec) => {
    const field = spec.field;
    const value = row[field], p = row.provenance?.[field];
    if (value === null) return p === void 0;
    if (!Number.isFinite(value) || value < 0 || value > 3e5 || !p) return false;
    try {
      const url = new URL(p.source);
      return p.series_id === String(spec.series_id) && p.station_id === String(spec.station_id) && p.observed_at === row.date + "T03:00:00.000Z" && Date.parse(p.period_end) - Date.parse(p.observed_at) === 864e5 && url.origin === "https://alerta.ina.gob.ar" && !url.username && !url.password && url.pathname === `/a5/obs/puntual/series/${spec.series_id}/observaciones`;
    } catch {
      return false;
    }
  }) && yacyreta_default.some(
    (spec) => row.provenance?.[spec.field]?.source === row.source
  );
}
function publicationDataset(d, options = {}) {
  const includeIna = options.includeIna === true || d.metadata.distribution_mode === "public_observations";
  const inaStations = includeIna && d.metadata.distribution_mode !== "browser_import" ? d.stations.filter(
    (station2) => stations_default.some(
      (entry) => station2.id === `ina:${entry.series_id}` && station2.name === entry.name
    ) && station2.source === "https://alerta.ina.gob.ar/a5"
  ) : [];
  const inaIds = new Set(inaStations.map((s) => s.id));
  const inaMeasurements = d.measurements.filter((m) => {
    if (!inaIds.has(m.station_id) || m.kind !== "observation" || m.unit !== "m" || !m.quality.includes("source_quality_unverified"))
      return false;
    if (m.station_id === "ina:34" && inaStations.some((s) => s.id === "ina:34" && s.external_id === "280") && m.series_id === "34" && m.source === PNA_CURRENT && m.quality.includes("pna_port_id_matches_ina_external_id"))
      return true;
    if (m.series_id !== m.station_id.slice(4)) return false;
    try {
      const url = new URL(m.source);
      return !url.username && !url.password && url.protocol === "https:" && url.hostname === "alerta.ina.gob.ar" && url.pathname === `/a5/obs/puntual/series/${m.series_id}/observaciones`;
    } catch {
      return false;
    }
  }).map((m) => ({
    ...m,
    raw_file: "Original INA/PNA preservado por ingesta; consultar source",
    quality: [
      .../* @__PURE__ */ new Set([
        ...m.quality,
        "public_factual_data_user_authorized",
        "specific_redistribution_license_unconfirmed"
      ])
    ]
  }));
  const station = {
    id: "ons:itaipu-reservoir",
    name: "Itaip\xFA \xB7 nivel de embalse",
    river: "Embalse de Itaip\xFA \xB7 datum del proveedor",
    country: "Brasil / Paraguay",
    region: null,
    longitude: null,
    latitude: null,
    external_id: "ITAIPU",
    source: "https://dados.ons.org.br/dataset/dados-hidrologicos-res",
    gauge_zero: null,
    alert: null,
    evacuation: null
  };
  const onsDischarges = d.discharges.filter(
    (x) => x.source.startsWith(
      "https://ons-aws-prod-opendata.s3.amazonaws.com/"
    ) && x.dam_name.includes("ITAIPU")
  ).map((x) => ({ ...x, raw_file: "Original ONS enlazado en source" }));
  const yacyretaDischarges = includeIna && d.metadata.distribution_mode !== "browser_import" ? d.discharges.filter(publicYacyreta).map((row) => ({
    ...row,
    raw_file: "Original INA preservado por ingesta; consultar provenance",
    provenance: Object.fromEntries(yacyreta_default.flatMap((spec) => {
      const field = spec.field;
      const p = row.provenance?.[field];
      return p ? [[field, {
        series_id: p.series_id,
        station_id: p.station_id,
        source: p.source,
        observed_at: p.observed_at,
        period_end: p.period_end,
        source_updated_at: p.source_updated_at,
        raw_file: "Original INA preservado por ingesta"
      }]] : [];
    })),
    quality: [.../* @__PURE__ */ new Set([...row.quality.split(";"), "public_factual_data_user_authorized", "specific_redistribution_license_unconfirmed"])].join(";")
  })) : [];
  const discharges = [...onsDischarges, ...yacyretaDischarges].sort((a, b) => a.date.localeCompare(b.date) || a.dam_id.localeCompare(b.dam_id));
  const onsMeasurements = onsDischarges.filter((x) => x.reservoir_level_m !== null).map((x) => ({
    station_id: station.id,
    series_id: "ons-daily-reservoir-level",
    observed_at: x.date + "T00:00:00.000Z",
    value: x.reservoir_level_m,
    unit: "m",
    kind: "observation",
    source: x.source,
    source_updated_at: null,
    published_at: null,
    ingested_at: x.ingested_at,
    quality: [
      "ONS_verified_daily",
      "daily_date_no_observation_time",
      "reservoir_datum_unverified",
      "no_alert_threshold"
    ],
    raw_file: "Original ONS enlazado en source",
    trend_m_per_day: null,
    status: "umbral desconocido"
  }));
  const measurements = [
    ...inaMeasurements,
    ...onsMeasurements
  ].toSorted((a, b) => a.observed_at.localeCompare(b.observed_at));
  if (!onsMeasurements.length)
    throw Error(
      "No hay niveles ONS con licencia identificada para el build alojado."
    );
  return {
    stations: [
      ...inaStations,
      station
    ],
    measurements,
    discharges,
    events: [],
    metadata: {
      start: measurements[0].observed_at.slice(0, 10),
      end: measurements.at(-1).observed_at.slice(0, 10),
      generated_at: d.metadata.generated_at,
      ...includeIna && d.metadata.pna_status ? { pna_status: d.metadata.pna_status } : {},
      date_basis: "INA/PNA: timestamp original; \xFAltima lectura directa PNA Rosario en hora civil argentina convertida a UTC. Yacyret\xE1: media diaria INA con intervalo original 03:00\u201303:00 UTC en provenance, sin calcular promedios propios. ONS: fecha diaria; 00:00 UTC es normalizaci\xF3n t\xE9cnica, no hora observada.",
      license_notice: (inaStations.length || yacyretaDischarges.length ? "INA/PNA: observaciones factuales de acceso p\xFAblico publicadas por autorizaci\xF3n expresa del responsable de PULSO, con atribuci\xF3n; licencia espec\xEDfica de redistribuci\xF3n no confirmada. " : "") + "Referencia portuaria: IGN/PNA, libre uso con cita IGN, vigencia y equivalencia de escala sin confirmar. ONS \xB7 Creative Commons Atribui\xE7\xE3o. Natural Earth \xB7 dominio p\xFAblico. Los archivos importados por usuarios permanecen privados.",
      distribution_mode: inaStations.length || yacyretaDischarges.length ? "public_observations" : "licensed_public"
    }
  };
}

// src/ingest-public.ts
async function refreshPublicData(options = {}) {
  const acquiredAt = options.acquiredAt ?? (/* @__PURE__ */ new Date()).toISOString();
  const start = options.start ?? process.env.PULSO_START ?? "2026-08-01";
  const end = options.end ?? process.env.PULSO_END ?? addDays(acquiredAt.slice(0, 10), 1);
  if (!isDay(start) || !isDay(end) || start >= end)
    throw Error("Intervalo p\xFAblico inv\xE1lido.");
  const base3 = "data/licensed";
  const previous = options.previousDataset ?? await loadDataset(base3).catch((error) => {
    if (error.code === "ENOENT") return void 0;
    throw error;
  });
  const unlock = await lockIngest(base3);
  try {
    const t = new Transport(
      options.offline ?? false,
      acquiredAt,
      `${base3}/raw`
    );
    const ina = await ingestIna(t, start, end);
    const rosario = ina.stations.find((s) => s.id === "ina:34");
    const pna = options.useRosarioFeed && !t.offline && rosario ? {
      measurements: retainedPnaObservations(previous, rosario, ina.measurements, start, end, acquiredAt),
      report: { port_id: "280", acquisition_failed: true, deferred_to_worker: true }
    } : await ingestPnaRosario(
      t,
      ina.stations,
      ina.measurements,
      start,
      end,
      previous
    );
    const discharges = [
      ...await ingestOns(t, start, end),
      ...await ingestYacyreta(t, start, end, ina.catalog)
    ];
    const onsRecord = t.records.find(
      (r) => r.alias.endsWith("ons-catalog.json")
    );
    const onsCatalog = JSON.parse(await readFile3(onsRecord.path, "utf8"));
    assertOnsLicense(onsCatalog);
    const generatedAt = t.records.map((r) => r.ingested_at).sort().at(-1);
    const dataset2 = publicationDataset({
      stations: ina.stations,
      measurements: [
        ...ina.measurements,
        ...pna.measurements
      ],
      discharges,
      events: [],
      metadata: {
        start,
        end: addDays(end, -1),
        generated_at: generatedAt,
        pna_status: {
          checked_at: t.records.find((r) => r.alias.endsWith("pna-current.html"))?.ingested_at ?? acquiredAt,
          available: !("acquisition_failed" in pna.report),
          latest_observed_at: "latest_observed_at" in pna.report ? pna.report.latest_observed_at : pna.measurements.at(-1)?.observed_at ?? null,
          latest_value_m: "latest_value_m" in pna.report ? pna.report.latest_value_m : pna.measurements.at(-1)?.value ?? null
        },
        date_basis: "INA/PNA: timestamp de la observaci\xF3n; ONS: fecha diaria; Yacyret\xE1: intervalo diario original",
        license_notice: "Fuentes p\xFAblicas con procedencia y autorizaci\xF3n registradas.",
        distribution_mode: "public_observations"
      }
    });
    for (const r of t.records)
      if (createHash4("sha256").update(await readFile3(r.path)).digest("hex") !== r.sha256)
        throw Error("Original p\xFAblico alterado.");
    const report2 = {
      requested_start: start,
      requested_end_exclusive: end,
      observation_cut: dataset2.metadata.end,
      stations: dataset2.stations.length,
      measurements: dataset2.measurements.length,
      discharges: dataset2.discharges.length,
      ina_stations: ina.stations.length,
      ina_measurements: ina.measurements.length,
      pna: pna.report
    };
    const sources = options.sourcesCSV ?? await readFile3("config/sources.csv", "utf8");
    await t.saveAliases();
    const root = await publishSnapshot(
      dataset2,
      report2,
      t.records,
      sources,
      base3
    );
    return { root, dataset: dataset2, report: report2 };
  } catch (error) {
    await writeFile4(
      `${base3}/last-failure.json`,
      JSON.stringify({ failed_at: acquiredAt, error: String(error) }, null, 2)
    );
    throw error;
  } finally {
    await unlock();
  }
}

// src/static-public-site.ts
import { readdir, readFile as readFile4, writeFile as writeFile5, mkdir as mkdir4, rm as rm2 } from "node:fs/promises";
import { createHash as createHash5 } from "node:crypto";
async function writePublicSiteData(input, options) {
  const { directory, basePath, sourcesCSV: sourcesCSV2, workerTemplate } = options;
  if (!/^\/(?:[a-zA-Z0-9_-]+\/)*$/.test(basePath))
    throw Error("Prefijo de publicaci\xF3n inv\xE1lido.");
  const dataset2 = publicationDataset(input);
  if (dataset2.measurements.some((m) => m.station_id.startsWith("local:")))
    throw Error("Se impide publicar una serie restringida.");
  const body = JSON.stringify(dataset2), id = createHash5("sha256").update(body).digest("hex").slice(0, 16), root = `data/snapshots/${id}`;
  await rm2(`${directory}/data/snapshots`, { recursive: true, force: true });
  await mkdir4(`${directory}/${root}/processed`, { recursive: true });
  await mkdir4(`${directory}/${root}/exports`, { recursive: true });
  await writeFile5(`${directory}/${root}/processed/dataset.json`, body);
  const tables = {
    stations: dataset2.stations,
    water_levels: dataset2.measurements,
    discharges: dataset2.discharges,
    dam_events: [],
    thresholds: dataset2.stations.flatMap(
      (station) => [
        { type: "alert", value: station.alert },
        { type: "evacuation", value: station.evacuation }
      ].filter((row) => row.value !== null).map((row) => ({
        station_id: station.id,
        ...row,
        unit: "m",
        valid_from: null,
        valid_to: null,
        source: station.source,
        quality: "validity_period_unknown"
      }))
    )
  };
  for (const [name, rows2] of Object.entries(tables))
    await writeFile5(
      `${directory}/${root}/exports/${name}.csv`,
      csv(rows2, rows2.length ? [...new Set(rows2.flatMap((row) => Object.keys(row)))] : ["no_verified_records"])
    );
  await writeFile5(`${directory}/${root}/exports/sources.csv`, sourcesCSV2);
  await writeFile5(
    `${directory}/data/current.json`,
    JSON.stringify({ version: 1, id, root })
  );
  let dataOrigin = options.dataOrigin || null;
  if (dataOrigin !== null) {
    const u = new URL(dataOrigin);
    if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash || !u.pathname.endsWith("/"))
      throw Error("Origen p\xFAblico de datos inv\xE1lido.");
    dataOrigin = u.href;
  }
  await writeFile5(
    `${directory}/runtime.json`,
    JSON.stringify({ data_origin: dataOrigin })
  );
  const paths = [], digests = [];
  async function walk(relative) {
    const dir = relative ? `${directory}/${relative}` : directory;
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort(
      (a, b) => a.name.localeCompare(b.name)
    )) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path);
      else if (!["sw.js", "precache.json"].includes(entry.name)) {
        if (!path.startsWith("territory/") || path === "territory/manifest.json") paths.push(basePath + path);
        digests.push(
          path + ":" + createHash5("sha256").update(await readFile4(`${directory}/${path}`)).digest("hex")
        );
      }
    }
  }
  await walk("");
  paths.push(basePath);
  const scope = "pulso-" + createHash5("sha256").update(basePath).digest("hex").slice(0, 8) + "-";
  const revision = createHash5("sha256").update(JSON.stringify({ digests, basePath, workerTemplate, dataOrigin })).digest("hex").slice(0, 12);
  const worker = workerTemplate.replace("__PULSO_CACHE_VERSION__", scope + revision).replace("__PULSO_CACHE_SCOPE__", scope).replace("__PULSO_DATA_ORIGIN__", JSON.stringify(dataOrigin));
  await writeFile5(`${directory}/sw.js`, worker);
  await writeFile5(`${directory}/precache.json`, JSON.stringify(paths));
  return {
    root,
    id,
    stations: dataset2.stations.length,
    measurements: dataset2.measurements.length
  };
}

// scripts/pages-refresh-entry.ts
var config = JSON.parse(await readFile5("jobs/config.json", "utf8"));
if (config.site_directory !== "site" || !/^\/[a-zA-Z0-9_-]+\/$/.test(config.base_path))
  throw Error("Configuraci\xF3n de Pages inv\xE1lida.");
var sourcesCSV = await readFile5("jobs/sources.csv", "utf8");
var previousPointer = JSON.parse(
  await readFile5(`${config.site_directory}/data/current.json`, "utf8")
);
if (!/^data\/snapshots\/[a-f0-9]{16}$/.test(previousPointer.root))
  throw Error("Puntero previo inv\xE1lido");
var seed = await readFile5(`${config.site_directory}/${previousPointer.root}/processed/dataset.json`, "utf8");
if (!previousPointer.root.endsWith(createHash6("sha256").update(seed).digest("hex").slice(0, 16)))
  throw Error("Integridad del corte incluido inv\xE1lida");
var previousDataset = JSON.parse(seed);
if (!process.argv.includes("--offline")) {
  try {
    const base3 = new URL(config.base_path, "https://agustin21089.github.io/");
    const response = await fetch(new URL("data/current.json", base3), {
      signal: AbortSignal.timeout(15e3),
      cache: "no-store"
    });
    if (!response.ok) throw Error("Corte previo no disponible");
    const pointer = await response.json();
    if (!/^data\/snapshots\/[a-f0-9]{16}$/.test(pointer.root))
      throw Error("Puntero remoto inv\xE1lido");
    const dataResponse = await fetch(
      new URL(pointer.root + "/processed/dataset.json", base3),
      { signal: AbortSignal.timeout(15e3), cache: "no-store" }
    );
    if (!dataResponse.ok) throw Error("Datos previos no disponibles");
    const body = await dataResponse.text();
    if (createHash6("sha256").update(body).digest("hex").slice(0, 16) !== pointer.root.split("/").at(-1))
      throw Error("Integridad del corte previo inv\xE1lida");
    const live = JSON.parse(body);
    const latestPna = (d) => d.measurements.filter(
      (m) => m.station_id === "ina:34" && m.source === "https://contenidosweb.prefecturanaval.gob.ar/alturas/index.php"
    ).map((m) => m.observed_at).sort().at(-1) ?? "";
    if (latestPna(live) > latestPna(previousDataset) || latestPna(live) === latestPna(previousDataset) && live.metadata.generated_at > previousDataset.metadata.generated_at)
      previousDataset = live;
  } catch {
    console.warn(
      "No se pudo consultar el despliegue anterior; se usa el corte verificado incluido."
    );
  }
}
var offline = process.argv.includes("--offline");
var rosarioOnly = { dataset: previousDataset, report: { mode: "rosario" } };
var { dataset: snapshot, report } = !offline && process.env.GITHUB_EVENT_NAME === "push" ? rosarioOnly : await refreshPublicData({
  previousDataset,
  useRosarioFeed: Boolean(rosario_feed_default.endpoint),
  sourcesCSV,
  offline
}).catch((error) => {
  if (offline) throw error;
  console.warn("::warning::Fall\xF3 la actualizaci\xF3n general. Se conserva el corte anterior y se consulta Rosario.", String(error));
  return rosarioOnly;
});
var dataset = snapshot;
if (rosario_feed_default.endpoint && !process.argv.includes("--offline")) {
  try {
    dataset = mergeRosarioFeed(snapshot, await fetchRosarioFeed(rosario_feed_default.endpoint));
    console.log("Rosario por Cloudflare", dataset.metadata.pna_status);
  } catch (error) {
    console.warn("Sin corte horario v\xE1lido. Se conserva la ingesta normal.", String(error));
  }
}
var latest = dataset.measurements.filter((m) => m.station_id === "ina:34").map((m) => argentinaDay(Date.parse(m.observed_at))).sort().at(-1);
var today = argentinaDay(Date.now());
var daily = !offline && latest && latest < today ? await fetchUnl(today).catch((error) => {
  console.warn("::warning::Sin respaldo UNL v\xE1lido", String(error));
  return null;
}) : null;
if (!dataset.discharges.some((d) => d.dam_id === "ina:yacyreta") || !stations_default.every(
  (entry) => dataset.stations.some((s) => s.id === `ina:${entry.series_id}` && s.name === entry.name) && dataset.measurements.some((m) => m.station_id === `ina:${entry.series_id}`)
) || !latest || !daily && latest < addDays(today, -2))
  throw Error(
    "Falta una estaci\xF3n configurada, sus observaciones, los caudales de Yacyret\xE1 o una lectura reciente de Rosario; se conserva la web publicada anterior."
  );
var index = config.site_directory + "/index.html";
var html = (await readFile5(index, "utf8")).replace(/<!--unl-->[\s\S]*?<!--end-unl-->/g, "");
var notice = daily ? `<!--unl--><aside style="background:#083b48;color:white;padding:12px 16px;text-align:center;font:16px/1.55 system-ui">
<strong>Rosario \xB7 ${daily.value.toFixed(2).replace(".", ",")} m</strong> \xB7 ${daily.day.split("-").reverse().join("/")} \xB7 Registro diario sin hora informada \xB7
<a style="color:#a3f5e5" href="${daily.source}">CIM\u2013UNL / Prefectura</a>
<small style="display:block">Respaldo diario. Los gr\xE1ficos conservan las mediciones con hora confirmada.</small></aside><!--end-unl-->` : "";
if (daily && !html.includes("<body>")) throw Error("Falta el cuerpo de la p\xE1gina");
await writeFile6(index, html.replace("<body>", "<body>" + notice));
await writeFile6(config.site_directory + "/data/rosario-daily.json", JSON.stringify(daily));
var result = await writePublicSiteData(dataset, {
  directory: config.site_directory,
  basePath: config.base_path,
  sourcesCSV,
  workerTemplate: await readFile5("jobs/sw.template.js", "utf8")
});
console.log(
  JSON.stringify(
    {
      ...report,
      ...result,
      ...rosario_feed_default.endpoint && !process.argv.includes("--offline") ? { pna: dataset.metadata.pna_status } : {},
      model: "constant_rate_scenario",
      warning: "Fechas hipot\xE9ticas; observaciones INA/PNA atribuidas y autorizadas por el responsable de PULSO, licencia espec\xEDfica no confirmada."
    },
    null,
    2
  )
);
