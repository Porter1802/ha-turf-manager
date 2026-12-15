/*
 * Turf Manager frontend: a dashboard strategy and a history card.
 *
 * Served by the Turf Manager integration and loaded on every page.
 *
 * - Dashboard strategy: adds "Turf Manager" to Settings > Dashboards > Add
 *   dashboard. The dashboard is generated each time it opens: one view per
 *   lawn, built from the lawn's entities, so it follows any lawns you add,
 *   rename or remove. Entities are found by their translation key, never by
 *   entity id, because Home Assistant builds entity ids from area and device
 *   names.
 * - History card (custom:turf-manager-log-card): a table of logged entries
 *   with filters and delete.
 * - Mix card (custom:turf-manager-mix-card): the products added to a lawn's
 *   mix so far, with remove and clear.
 * - Inventory card (custom:turf-manager-inventory-card, fork): stock of every
 *   tracked product, purchase history, season spend, and forms to log a
 *   purchase or a stock count.
 */

const DOMAIN = "turf_manager";
const STRATEGY_TYPE = "turf-manager";
const ELEMENT_NAME = `ll-strategy-dashboard-${STRATEGY_TYPE}`;
const CARD_TYPE = "turf-manager-log-card";
const MIX_CARD_TYPE = "turf-manager-mix-card";
const INVENTORY_CARD_TYPE = "turf-manager-inventory-card";

const ACTIVITIES = [
  ["scarify", "Scarified"],
  ["core", "Cored"],
  ["aerate", "Aerated"],
  ["top_dress", "Top dressed"],
  ["level", "Levelled"],
  ["overseed", "Overseeded"],
  ["soil_test", "Soil tested"],
  ["other", "Other activity"],
];

const HALF = { grid_options: { columns: 6 } };
const FULL = { grid_options: { columns: 12 } };

/** Group this integration's enabled entities by device: { deviceId: { "domain:key": entityId } }. */
function entitiesByDevice(hass) {
  const byDevice = {};
  for (const entity of Object.values(hass.entities || {})) {
    if (entity.platform !== DOMAIN || !entity.device_id || entity.hidden) continue;
    if (!(entity.entity_id in hass.states)) continue; // disabled or not loaded
    const [domain, objectId] = entity.entity_id.split(".");
    const key = entity.translation_key || objectId;
    if (!byDevice[entity.device_id]) byDevice[entity.device_id] = {};
    byDevice[entity.device_id][`${domain}:${key}`] = entity.entity_id;
  }
  return byDevice;
}

function deviceName(hass, deviceId, fallback) {
  const device = (hass.devices || {})[deviceId];
  return (device && (device.name_by_user || device.name)) || fallback;
}

function slugify(text) {
  return (
    String(text)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "lawn"
  );
}

/* Card helpers. Each returns null when its entity doesn't exist (e.g. disabled). */

function tile(entity, name, extra = {}) {
  return entity ? { type: "tile", entity, ...(name ? { name } : {}), ...HALF, ...extra } : null;
}

function heading(text, icon, style = "title") {
  return { type: "heading", heading: text, icon, heading_style: style };
}

/**
 * A compact form: dropdowns for selects, type-in boxes for numbers, a date
 * picker for dates and a labelled button for the log action.
 */
function form(rows) {
  const entities = rows.filter((row) => row && row.entity);
  return entities.length ? { type: "entities", entities, state_color: false, ...FULL } : null;
}

function row(entity, name) {
  return entity ? { entity, name } : null;
}

function logRow(entity, name, action = "Log") {
  return entity ? { entity, name, action_name: action } : null;
}

/** A section with a heading; null if it would have nothing but headings. */
function section(title, icon, cards) {
  const content = cards.filter(Boolean);
  if (!content.some((card) => card.type !== "heading")) return null;
  return { type: "grid", cards: [heading(title, icon), ...content] };
}

/** Shown only when days since the last application have no temperature data. */
function missingDataNotice(entity) {
  if (!entity) return null;
  return {
    type: "markdown",
    show_empty: false,
    content:
      `{% set m = state_attr('${entity}', 'missing_days') or [] %}` +
      "{% if m | count %}" +
      "**{{ m | count }} day{{ '' if m | count == 1 else 's' }} without temperature data** " +
      "since the last application, counted as 0 GDD. Fill them in with " +
      "*Turf Manager: Set daily temperature* under Developer tools → Actions." +
      "{% endif %}",
    ...FULL,
  };
}

/** A lawn not tracking PGR has none of its PGR entities. */
function tracksPgr(e) {
  return Boolean(e["sensor:gdd_since_pgr"]);
}

function pgrSection(e) {
  if (!tracksPgr(e)) return null;
  const progress = e["sensor:pgr_progress"];
  // Progress is unknown until a PGR application is recorded; a gauge can't show
  // that ("non-numeric entity"), so a prompt takes its place until then.
  const noValue = ["unknown", "unavailable"];
  const gauge = progress
    ? {
        type: "gauge",
        entity: progress,
        name: "PGR progress",
        min: 0,
        max: 120,
        needle: true,
        severity: { green: 0, yellow: 85, red: 100 },
        visibility: [{ condition: "state", entity: progress, state_not: noValue }],
      }
    : null;
  const noPgrYet = progress
    ? {
        type: "markdown",
        content:
          "### No PGR recorded yet\n" +
          "Set **Last applied** below to your last application, or press **Log** on " +
          "**Applied today**. Progress shows here once there is one.",
        visibility: [{ condition: "state", entity: progress, state: noValue }],
      }
    : null;
  const keyTiles = [
    tile(e["sensor:gdd_since_pgr"], "GDD since PGR"),
    tile(e["sensor:pgr_next_due"], "Next due"),
    tile(e["sensor:gdd_today"], "GDD today"),
  ].filter(Boolean);

  // The gauge sits beside a stack of three tiles of about the same height.
  let summary;
  if (gauge && keyTiles.length) {
    summary = [
      { ...gauge, ...HALF },
      { ...noPgrYet, ...HALF },
      { type: "vertical-stack", cards: keyTiles.map(({ grid_options, ...card }) => card), ...HALF },
    ];
  } else {
    summary = gauge ? [{ ...gauge, ...FULL }, { ...noPgrYet, ...FULL }] : keyTiles;
  }

  return section("Plant growth regulator", "mdi:sprout", [
    ...summary,
    missingDataNotice(e["sensor:gdd_since_pgr"]),
    tile(e["sensor:pgr_relative_growth"], "Relative growth", FULL),
    form([
      row(e["date:last_pgr_application"], "Last applied"),
      logRow(e["button:log_pgr_today"], "Applied today"),
    ]),
  ]);
}

function mixCard(mixSensor, deviceId) {
  if (!mixSensor) return null;
  return {
    type: `custom:${MIX_CARD_TYPE}`,
    entity: mixSensor,
    device_id: deviceId,
    // Only shown while a mix is being built.
    visibility: [{ condition: "numeric_state", entity: mixSensor, above: 0 }],
    ...FULL,
  };
}

function mowingAndProductsSection(e, deviceId) {
  const products = [
    tile(e["sensor:last_application"], "Last application"),
    tile(e["sensor:nitrogen_season"], "N this season"),
    form([
      row(e["date:log_date"], "Date"),
      row(e["select:product"], "Product"),
      row(e["number:application_rate"], "Rate"),
      logRow(e["button:save_default_rate"], "Make this the product's usual rate", "Save"),
      logRow(e["button:add_to_mix"], "Add to mix (for several products)", "Add"),
      logRow(e["button:log_application"], "Log an application"),
    ]),
    mixCard(e["sensor:application_mix"], deviceId),
  ].filter(Boolean);
  return section("Mowing", "mdi:mower", [
    tile(e["sensor:last_mowed"], "Last mowed"),
    tile(e["sensor:last_cut_height"], "Last height"),
    form([
      row(e["date:log_date"], "Date"),
      row(e["select:mower_type"], "Mower type"),
      row(e["number:cut_height"], "Cut height"),
      logRow(e["button:log_mow"], "Log a mow"),
    ]),
    ...(products.length ? [heading("Products", "mdi:spray"), ...products] : []),
  ]);
}

function weatherCards(hass, e) {
  const todaySensor = e["sensor:mean_temperature_today"];
  const weatherEntity = todaySensor
    ? (hass.states[todaySensor].attributes || {}).weather_entity
    : null;
  const cards = [
    tile(todaySensor, "Mean today"),
    tile(e["sensor:mean_temperature_yesterday"], "Mean yesterday"),
    // Without the PGR section, GDD today sits here beside the temperatures.
    tracksPgr(e) ? null : tile(e["sensor:gdd_today"], "GDD today"),
    weatherEntity && weatherEntity in hass.states
      ? {
          type: "weather-forecast",
          entity: weatherEntity,
          forecast_type: "daily",
          show_current: false,
          show_forecast: true,
          ...FULL,
        }
      : null,
  ].filter(Boolean);
  return cards.length ? [heading("Weather", "mdi:weather-partly-cloudy"), ...cards] : [];
}

/**
 * Watering: last watered and the total, then a row per zone (its on/off tile, or when a
 * hand-watered zone was last watered, beside that zone's own 7-day minutes), then a form
 * to log watering by hand against a zone.
 */
function irrigationCards(hass, e) {
  const total = e["sensor:watering_7d"];
  const totalState = total ? hass.states[total] : null;
  const zones = (totalState && totalState.attributes && totalState.attributes.zones) || [];
  const exists = (entityId) => Boolean(entityId) && entityId in hass.states;
  const zoneRows = zones.flatMap((zone) => [
    exists(zone.entity_id)
      ? tile(zone.entity_id, zone.name, {
          tap_action: { action: "toggle" },
          state_content: ["state", "last_changed"],
        })
      : exists(zone.last_run_entity)
        ? tile(zone.last_run_entity, `${zone.name}, last watered`)
        : null,
    exists(zone.minutes_entity) ? tile(zone.minutes_entity, `${zone.name}, 7 days`) : null,
  ]);
  const cards = [
    tile(e["sensor:last_watered"], "Last watered"),
    tile(total, zones.length ? "All zones, 7 days" : "Last 7 days"),
    ...zoneRows,
    form([
      row(e["date:log_date"], "Date"),
      zones.length ? row(e["select:watering_zone"], "Zone") : null,
      row(e["number:watering_minutes"], "Minutes"),
      logRow(e["button:log_watering"], "Log watering by hand"),
    ]),
  ].filter(Boolean);
  return cards.length ? [heading("Irrigation", "mdi:sprinkler-variant"), ...cards] : [];
}

function renovationAndWeatherSection(hass, e) {
  return section("Renovation", "mdi:shovel", [
    ...ACTIVITIES.map(([key, label]) => tile(e[`sensor:last_${key}`], label)),
    form([
      row(e["date:log_date"], "Date"),
      row(e["select:activity"], "Activity"),
      logRow(e["button:log_activity"], "Log it"),
    ]),
    ...irrigationCards(hass, e),
    ...weatherCards(hass, e),
  ]);
}

/** One tab per lawn: three columns of similar height. */
function lawnView(hass, lawn) {
  const e = lawn.entities;
  return {
    type: "sections",
    title: lawn.name,
    path: slugify(lawn.name),
    max_columns: 3,
    sections: [
      pgrSection(e),
      mowingAndProductsSection(e, lawn.id),
      renovationAndWeatherSection(hass, e),
    ].filter(Boolean),
  };
}

/** Everything logged, the calendars and the GDD graph, for all lawns. */
function historyView(lawns) {
  const single = lawns.length === 1;
  const calendars = lawns.map((l) => l.entities["calendar:lawn_calendar"]).filter(Boolean);
  const gdd = lawns
    .filter((l) => l.entities["sensor:gdd_since_pgr"])
    .map((l) => ({ entity: l.entities["sensor:gdd_since_pgr"], name: single ? "GDD" : l.name }));
  return {
    type: "sections",
    title: "History",
    path: "history",
    max_columns: 2,
    sections: [
      section("Log", "mdi:format-list-bulleted", [
        {
          type: `custom:${CARD_TYPE}`,
          title: "",
          ...(single ? { device_id: lawns[0].id } : {}),
          ...FULL,
        },
      ]),
      section("Calendar", "mdi:calendar", [
        calendars.length
          ? { type: "calendar", entities: calendars, initial_view: "dayGridMonth", ...FULL }
          : null,
      ]),
      section("GDD since PGR", "mdi:chart-line", [
        gdd.length ? { type: "history-graph", hours_to_show: 24 * 60, entities: gdd, ...FULL } : null,
      ]),
    ].filter(Boolean),
  };
}

/** GDD since PGR counted by each sensor and method, with the difference from the main figure. */
function comparisonCards(e) {
  const compare = (key, name) =>
    tile(e[`sensor:${key}`], name, { state_content: ["state", "difference"] });
  const tiles = [
    compare("gdd_since_pgr_mean", "Main sensor, daily-mean method"),
    compare("gdd_since_pgr_minmax", "Main sensor, min/max method"),
    compare("gdd_since_pgr_fallback", "Fallback sensor, daily-mean method"),
    compare("gdd_since_pgr_fallback_minmax", "Fallback sensor, min/max method"),
  ].filter(Boolean);
  if (!tiles.length) return [];
  const main = e["sensor:gdd_since_pgr"];
  const since = main
    ? `{% set d = state_attr('${main}', 'last_application') %}` +
      "{% if d %}**Totals since the last PGR application, {{ as_datetime(d).strftime('%a %-d %b') }}** " +
      "{% set n = state_attr('" + main + "', 'days_since_application') %}" +
      "({{ n }} day{{ '' if n == 1 else 's' }}, main GDD " +
      "{{ states('" + main + "') }}).{% else %}**No PGR recorded yet**, so there's nothing to total.{% endif %} "
    : "";
  return [
    heading("GDD since last PGR, compared", "mdi:compare-horizontal", "subtitle"),
    {
      type: "markdown",
      content:
        since +
        "Each total is counted from that application to now. *Daily mean* averages every " +
        "reading through each day; *min/max* uses (high + low) ÷ 2. The second figure is the " +
        "difference from your main GDD.",
      ...FULL,
    },
    ...tiles,
  ];
}

/** The rarely changed per-lawn settings. */
function settingsView(lawns) {
  return {
    type: "sections",
    title: "Settings",
    path: "settings",
    max_columns: 3,
    sections: [
      ...lawns.map((lawn) =>
        section(lawn.name, "mdi:grass", [
          form([
            row(lawn.entities["select:pgr_product"], "PGR product"),
            row(lawn.entities["number:gdd_target"], "GDD target"),
            row(lawn.entities["number:base_temperature"], "Base temperature"),
          ]),
          ...comparisonCards(lawn.entities),
        ]),
      ),
      section("Lawns and products", "mdi:cog", [
        {
          type: "markdown",
          content:
            "Add or edit lawns and products, and change the temperature sensors, under " +
            "**Settings → Devices & services → Turf Manager**.",
          ...FULL,
        },
      ]),
    ].filter(Boolean),
  };
}

function emptyView() {
  return {
    type: "sections",
    title: "Lawn",
    path: "lawn",
    sections: [
      {
        type: "grid",
        cards: [
          {
            type: "markdown",
            content:
              "## No lawns yet\n\nAdd Turf Manager and a lawn from " +
              "**Settings → Devices & services**, then come back here.",
          },
        ],
      },
    ],
  };
}

/** A tracked product's device: it has the stock sensor or the low-stock sensor. */
function isProductDevice(entities) {
  return Boolean(entities["sensor:product_stock"] || entities["binary_sensor:product_low_stock"]);
}

/** Stock, purchases and spend for every tracked product. */
function inventoryView() {
  return {
    type: "sections",
    title: "Inventory",
    path: "inventory",
    max_columns: 2,
    sections: [
      {
        type: "grid",
        cards: [
          heading("Products", "mdi:package-variant"),
          { type: `custom:${INVENTORY_CARD_TYPE}`, ...FULL },
        ],
      },
    ],
  };
}

/** Build the dashboard config. Exported so it can be tested outside a browser. */
function generateDashboard(config, hass) {
  const byDevice = entitiesByDevice(hass);
  // Every Turf Manager device is a lawn, except the devices of tracked products
  // (fork: inventory). Don't key a lawn on one sensor: lawns not tracking PGR
  // have no GDD sensor, and any sensor can be hidden.
  const productIds = Object.keys(byDevice).filter((id) => isProductDevice(byDevice[id]));
  const lawns = Object.keys(byDevice)
    .filter((id) => !productIds.includes(id))
    .map((id) => ({ id, name: deviceName(hass, id, "Lawn"), entities: byDevice[id] }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const views = lawns.length
    ? [
        ...lawns.map((lawn) => lawnView(hass, lawn)),
        ...(productIds.length ? [inventoryView()] : []),
        historyView(lawns),
        settingsView(lawns),
      ]
    : [emptyView()];

  // Keep view paths unique (a lawn could be called "History").
  const seen = {};
  for (const view of views) {
    const base = view.path;
    seen[base] = (seen[base] || 0) + 1;
    if (seen[base] > 1) view.path = `${base}-${seen[base]}`;
  }
  return { title: (config && config.title) || "Lawn", views };
}

class TurfManagerDashboardStrategy extends (globalThis.HTMLElement || class {}) {
  static async generate(config, hass) {
    return generateDashboard(config, hass);
  }
}

if (globalThis.customElements && !customElements.get(ELEMENT_NAME)) {
  customElements.define(ELEMENT_NAME, TurfManagerDashboardStrategy);
}

if (globalThis.window) {
  window.customStrategies = window.customStrategies || [];
  if (!window.customStrategies.some((s) => s.type === STRATEGY_TYPE)) {
    window.customStrategies.push({
      type: STRATEGY_TYPE,
      strategyType: "dashboard",
      name: "Turf Manager",
      description: "PGR timing, mowing, applications and the lawn care log for every lawn.",
    });
  }
}

/* ------------------------------------------------------------------------ */
/* History card                                                             */
/* ------------------------------------------------------------------------ */

const FILTERS = [
  { key: "all", label: "All" },
  { key: "pgr", label: "PGR" },
  { key: "application", label: "Applications" },
  { key: "mow", label: "Mowing" },
  { key: "activity", label: "Activities" },
  { key: "irrigation", label: "Watering" },
  // Fork (inventory): shown only when a product's stock is tracked; read from get_inventory.
  { key: "purchases", label: "Purchases", needsStock: true },
];

/** Entity ids of tracked products' stock sensors. */
function stockSensors(hass) {
  return Object.values((hass && hass.entities) || {})
    .filter((e) => e.platform === DOMAIN && e.translation_key === "product_stock")
    .map((e) => e.entity_id);
}

/** Changes whenever any product's stock, last count or last purchase changes. */
function stockSignature(hass) {
  return stockSensors(hass)
    .map((id) => {
      const state = hass.states[id];
      if (!state) return "";
      const a = state.attributes || {};
      const ref = (r) => (r && r.id) || "";
      return `${state.state}|${ref(a.last_count)}|${ref(a.last_purchase)}|${a.spend_season ?? ""}`;
    })
    .join(",");
}

function formatAmount(value, unit) {
  return `${Number(value).toLocaleString(undefined, { maximumFractionDigits: 3 })} ${unit || ""}`.trim();
}

// Today as YYYY-MM-DD in this browser's time zone. The inventory forms send no
// date for today, so the record is timed "now" instead of starting at midnight
// (which would put it before sprays logged earlier the same day).
function localToday() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function formatMoney(value, currency, locale) {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency: currency || "AUD" }).format(value);
  } catch (err) {
    return `${currency || ""} ${Number(value).toFixed(2)}`.trim();
  }
}

/** A purchase as a history row: "Bought Threeway 2 L (1 pack)". */
function purchaseEntry(record, currency, locale) {
  const packs = record.packs ? ` (${record.packs} pack${record.packs === 1 ? "" : "s"})` : "";
  const details = [];
  if (record.price !== undefined && record.price !== null) details.push(formatMoney(record.price, currency, locale));
  if (record.supplier) details.push(record.supplier);
  if (record.notes) details.push(record.notes);
  return {
    ...record,
    kind: "purchase",
    summary: `Bought ${record.product_name} ${formatAmount(record.amount, record.unit)}${packs}`,
    purchase_details: details.join(" · "),
  };
}

const KIND_ICONS = {
  application: "mdi:spray",
  mow: "mdi:mower",
  activity: "mdi:shovel",
  irrigation: "mdi:sprinkler-variant",
  purchase: "mdi:cart-outline",
};

function escapeHtml(value) {
  return String(value === null || value === undefined ? "" : value).replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch],
  );
}

function filterEntries(entries, filter) {
  if (filter === "pgr") return entries.filter((e) => e.kind === "application" && e.is_pgr);
  if (filter && filter !== "all") return entries.filter((e) => e.kind === filter);
  return entries;
}

function entryIcon(entry) {
  if (entry.kind === "application" && entry.is_pgr) return "mdi:sprout";
  if (entry.kind === "irrigation" && entry.source === "manual") return "mdi:watering-can";
  return KIND_ICONS[entry.kind] || "mdi:grass";
}

/** Secondary line: amounts, nutrients, clippings, weather and notes. */
function entryDetails(entry) {
  if (entry.kind === "purchase") return entry.purchase_details || "";
  const parts = [];
  if (entry.kind === "application") {
    const items = (entry.products || [entry]).filter(
      (item) => item.total_amount !== undefined && item.total_amount !== null,
    );
    if (items.length && entry.area_m2) {
      const totals = items.map((item) => {
        const name = entry.products ? `${item.product_name} ` : "";
        return `${name}${Math.round(item.total_amount)} ${item.total_unit || ""}`.trim();
      });
      parts.push(`${totals.join(", ")} over ${entry.area_m2} m²`);
    }
    if (entry.n_g_m2) parts.push(`N ${entry.n_g_m2} g/m²`);
  }
  if (entry.kind === "irrigation") {
    parts.push(entry.source === "manual" ? "By hand" : "Automatic");
  }
  if (entry.clippings_l !== undefined && entry.clippings_l !== null) {
    parts.push(`${entry.clippings_l} L clippings`);
  }
  if (entry.weather) {
    const bits = Object.entries(entry.weather).map(
      ([key, reading]) => `${key.replace(/_/g, " ")} ${reading.value}${reading.unit || ""}`,
    );
    if (bits.length) parts.push(bits.join(", "));
  }
  if (entry.notes) parts.push(entry.notes);
  return parts.join(" · ");
}

function formatWhen(entry, locale) {
  const day = new Date(`${entry.date}T12:00:00`);
  const date = day.toLocaleDateString(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  if (entry.all_day) return date;
  const time = new Date(entry.start).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  return `${date}, ${time}`;
}

const CARD_STYLES = `
  ha-card { overflow: hidden; }
  .filters { display: flex; flex-wrap: wrap; gap: 8px; padding: 12px 16px 4px; }
  .filters button {
    border: 1px solid var(--divider-color); border-radius: 16px; padding: 4px 12px;
    background: none; color: var(--primary-text-color); font: inherit; cursor: pointer;
  }
  .filters button.active {
    background: var(--primary-color); border-color: var(--primary-color);
    color: var(--text-primary-color, #fff);
  }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 10px 16px; border-top: 1px solid var(--divider-color); vertical-align: top; }
  td.when { white-space: nowrap; color: var(--secondary-text-color); width: 1%; }
  td.what ha-icon { --mdc-icon-size: 18px; color: var(--secondary-text-color); margin-right: 6px; }
  .summary { color: var(--primary-text-color); }
  .details { color: var(--secondary-text-color); font-size: 0.9em; margin-top: 2px; }
  td.actions { width: 1%; white-space: nowrap; text-align: right; }
  td.actions button {
    background: none; border: none; cursor: pointer; padding: 4px 6px;
    color: var(--secondary-text-color); font: inherit; border-radius: 4px;
  }
  td.actions button:hover { color: var(--primary-text-color); }
  td.actions button.danger { color: var(--error-color); font-weight: 500; }
  .message { padding: 16px; color: var(--secondary-text-color); }
  .error { color: var(--error-color); }
  .more { display: block; width: 100%; padding: 12px; background: none; border: none;
    border-top: 1px solid var(--divider-color); color: var(--primary-color); font: inherit; cursor: pointer; }
  @media (max-width: 500px) { td.when { white-space: normal; width: auto; } td { padding: 8px 10px; } }
`;

/** A table of a lawn's logged entries with filters and delete. */
class TurfManagerLogCard extends (globalThis.HTMLElement || class {}) {
  constructor() {
    super();
    this._filter = "all";
    this._entries = null;
    this._error = null;
    this._confirming = null;
    this._busy = false;
    this._signature = undefined;
    this._purchases = null; // loaded the first time the Purchases chip is chosen
    this._stockSignature = undefined;
  }

  static getStubConfig() {
    return { title: "Lawn history" };
  }

  setConfig(config) {
    this._config = { title: "Lawn history", page_size: 15, ...config };
    this._limit = this._config.page_size;
    if (!this.shadowRoot) {
      this.attachShadow({ mode: "open" });
      this.shadowRoot.addEventListener("click", (ev) => this._onClick(ev));
    }
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    // Reload whenever a lawn's "Log entries" sensor changes (an entry was added, edited or deleted).
    const signature = this._logSignature(hass);
    if (signature !== this._signature) {
      this._signature = signature;
      this._load();
    }
    const stock = stockSignature(hass);
    if (stock !== this._stockSignature) {
      const first = this._stockSignature === undefined;
      this._stockSignature = stock;
      if (this._purchases !== null) this._loadPurchases();
      else if (first) this._render();
    }
  }

  async _loadPurchases() {
    try {
      const result = await this._call("get_inventory", {}, true);
      const response = (result && result.response) || {};
      const locale = (this._hass && this._hass.locale && this._hass.locale.language) || undefined;
      this._purchases = (response.records || [])
        .filter((r) => r.type === "purchase")
        .map((r) => purchaseEntry(r, response.currency, locale))
        .reverse(); // newest first
      this._error = null;
    } catch (err) {
      this._error = (err && err.message) || String(err);
    }
    this._render();
  }

  getCardSize() {
    return 2 + Math.min(this._limit || 15, (this._entries || []).length);
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6 };
  }

  _logSignature(hass) {
    return Object.values(hass.entities || {})
      .filter(
        (e) =>
          e.platform === DOMAIN &&
          e.translation_key === "log_entries" &&
          (!this._config.device_id || e.device_id === this._config.device_id),
      )
      .map((e) => {
        const state = hass.states[e.entity_id];
        return state ? `${state.state}|${state.attributes.last_modified}` : "";
      })
      .join(",");
  }

  async _call(service, data, returnResponse = false) {
    const message = { type: "call_service", domain: DOMAIN, service, service_data: data };
    if (returnResponse) message.return_response = true;
    return this._hass.callWS(message);
  }

  async _load() {
    if (!this._hass || !this._config) return;
    const data = this._config.device_id ? { device_id: [this._config.device_id] } : {};
    try {
      const result = await this._call("get_history", data, true);
      const entries = (result && result.response && result.response.entries) || [];
      this._entries = entries.slice().reverse(); // newest first
      this._error = null;
    } catch (err) {
      this._error = (err && err.message) || String(err);
    }
    this._render();
  }

  async _delete(entryId) {
    this._busy = true;
    this._render();
    try {
      await this._call("delete_entry", { entry_id: entryId });
      this._confirming = null;
    } catch (err) {
      this._error = (err && err.message) || String(err);
    }
    this._busy = false;
    await this._load();
  }

  _onClick(ev) {
    const button = ev.target.closest("button");
    if (!button || this._busy) return;
    const { action, value } = button.dataset;
    if (action === "filter") {
      this._filter = value;
      this._limit = this._config.page_size;
      this._confirming = null;
      if (value === "purchases" && this._purchases === null) this._loadPurchases();
    } else if (action === "ask-delete") {
      this._confirming = value;
    } else if (action === "cancel") {
      this._confirming = null;
    } else if (action === "delete") {
      this._delete(value);
      return;
    } else if (action === "more") {
      this._limit += this._config.page_size;
    } else {
      return;
    }
    this._render();
  }

  _row(entry, locale, showLawn) {
    const id = escapeHtml(entry.id);
    const details = entryDetails(entry);
    const lawn = showLawn && entry.lawn ? `${escapeHtml(entry.lawn)} · ` : "";
    // Purchases are deleted on the Inventory tab.
    const actions = entry.kind === "purchase" ? "" :
      this._confirming === entry.id
        ? `<button class="danger" data-action="delete" data-value="${id}">Delete</button>` +
          `<button data-action="cancel">Cancel</button>`
        : `<button data-action="ask-delete" data-value="${id}" title="Delete entry" aria-label="Delete entry">` +
          `<ha-icon icon="mdi:delete-outline"></ha-icon></button>`;
    return `
      <tr>
        <td class="when">${escapeHtml(formatWhen(entry, locale))}</td>
        <td class="what">
          <div class="summary"><ha-icon icon="${entryIcon(entry)}"></ha-icon>${escapeHtml(entry.summary)}</div>
          ${details || lawn ? `<div class="details">${lawn}${escapeHtml(details)}</div>` : ""}
        </td>
        <td class="actions">${actions}</td>
      </tr>`;
  }

  _render() {
    if (!this.shadowRoot || !this._config) return;
    const locale = (this._hass && this._hass.locale && this._hass.locale.language) || undefined;
    const purchases = this._filter === "purchases";
    const entries = purchases ? this._purchases || [] : filterEntries(this._entries || [], this._filter);
    const shown = entries.slice(0, this._limit);
    const showLawn = !this._config.device_id;
    const title = this._config.title ? ` header="${escapeHtml(this._config.title)}"` : "";
    const hasStock = stockSensors(this._hass).length > 0;

    const filters = FILTERS.filter((f) => !f.needsStock || hasStock).map(
      (f) =>
        `<button data-action="filter" data-value="${f.key}"` +
        `${f.key === this._filter ? ' class="active"' : ""}>${f.label}</button>`,
    ).join("");

    let body;
    if ((purchases ? this._purchases : this._entries) === null && !this._error) {
      body = `<div class="message">Loading…</div>`;
    } else if (!shown.length) {
      body = `<div class="message">Nothing logged${this._filter === "all" ? "" : " of this kind"} yet.</div>`;
    } else {
      body =
        `<table><tbody>${shown.map((e) => this._row(e, locale, showLawn)).join("")}</tbody></table>` +
        (entries.length > shown.length
          ? `<button class="more" data-action="more">Show more (${entries.length - shown.length})</button>`
          : "");
    }
    const error = this._error ? `<div class="message error">${escapeHtml(this._error)}</div>` : "";

    this.shadowRoot.innerHTML =
      `<style>${CARD_STYLES}</style>` +
      `<ha-card${title}><div class="filters">${filters}</div>${error}${body}</ha-card>`;
  }
}

if (globalThis.customElements && !customElements.get(CARD_TYPE)) {
  customElements.define(CARD_TYPE, TurfManagerLogCard);
}

/* ------------------------------------------------------------------------ */
/* Mix card                                                                 */
/* ------------------------------------------------------------------------ */

const MIX_STYLES = `
  .title { display: flex; align-items: center; gap: 8px; padding: 12px 16px 4px; font-weight: 500; }
  .title ha-icon { --mdc-icon-size: 20px; color: var(--secondary-text-color); }
  ul { list-style: none; margin: 0; padding: 0 8px 0 16px; }
  li { display: flex; align-items: center; gap: 8px; padding: 6px 0;
    border-bottom: 1px solid var(--divider-color); }
  li:last-child { border-bottom: none; }
  .name { flex: 1; color: var(--primary-text-color); }
  .rate { color: var(--secondary-text-color); white-space: nowrap; }
  button { background: none; border: none; cursor: pointer; font: inherit; border-radius: 4px; }
  button.remove { color: var(--secondary-text-color); padding: 4px; }
  button.remove:hover { color: var(--error-color); }
  .footer { display: flex; align-items: center; gap: 8px; padding: 8px 16px 12px;
    color: var(--secondary-text-color); font-size: 0.9em; }
  .footer span { flex: 1; }
  button.clear { color: var(--primary-color); padding: 6px 8px; font-weight: 500; }
  .error { color: var(--error-color); padding: 0 16px 12px; }
`;

/** The products added to a lawn's mix so far, with remove and clear. */
class TurfManagerMixCard extends (globalThis.HTMLElement || class {}) {
  static getStubConfig() {
    return {};
  }

  setConfig(config) {
    if (!config || !config.entity) throw new Error("Set entity to a lawn's Application mix sensor");
    this._config = config;
    if (!this.shadowRoot) {
      this.attachShadow({ mode: "open" });
      this.shadowRoot.addEventListener("click", (ev) => this._onClick(ev));
    }
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    const state = hass.states[this._config.entity];
    if (state !== this._state) {
      this._state = state;
      this._render();
    }
  }

  getCardSize() {
    return 2 + this._items().length;
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6 };
  }

  _items() {
    const state = this._state;
    return (state && state.attributes && state.attributes.products) || [];
  }

  async _call(service, data) {
    try {
      this._error = null;
      await this._hass.callWS({
        type: "call_service",
        domain: DOMAIN,
        service,
        service_data: { device_id: [this._config.device_id], ...data },
      });
    } catch (err) {
      this._error = (err && err.message) || String(err);
      this._render();
    }
  }

  _onClick(ev) {
    const button = ev.target.closest("button");
    if (!button || !this._hass) return;
    if (button.dataset.action === "remove") this._call("mix_remove", { product: button.dataset.value });
    if (button.dataset.action === "clear") this._call("mix_clear", {});
  }

  _render() {
    if (!this.shadowRoot || !this._config) return;
    const items = this._items();
    const rows = items
      .map((item) => {
        const rate = item.rate === null || item.rate === undefined ? "" : `${item.rate} ${item.unit || ""}`;
        return (
          `<li><span class="name">${escapeHtml(item.product)}</span>` +
          `<span class="rate">${escapeHtml(rate.trim())}</span>` +
          `<button class="remove" data-action="remove" data-value="${escapeHtml(item.product_id)}"` +
          ` title="Remove from mix" aria-label="Remove ${escapeHtml(item.product)} from mix">` +
          `<ha-icon icon="mdi:close"></ha-icon></button></li>`
        );
      })
      .join("");
    const count = `${items.length} product${items.length === 1 ? "" : "s"}`;
    this.shadowRoot.innerHTML =
      `<style>${MIX_STYLES}</style><ha-card>` +
      `<div class="title"><ha-icon icon="mdi:flask-outline"></ha-icon>In this mix · ${count}</div>` +
      `<ul>${rows}</ul>` +
      `<div class="footer"><span>Log an application logs these together.</span>` +
      `<button class="clear" data-action="clear">Clear</button></div>` +
      (this._error ? `<div class="error">${escapeHtml(this._error)}</div>` : "") +
      `</ha-card>`;
  }
}

if (globalThis.customElements && !customElements.get(MIX_CARD_TYPE)) {
  customElements.define(MIX_CARD_TYPE, TurfManagerMixCard);
}

/* ------------------------------------------------------------------------ */
/* Inventory card (fork)                                                    */
/* ------------------------------------------------------------------------ */

const INVENTORY_STYLES = `
  ${CARD_STYLES}
  h3 { margin: 0; padding: 14px 16px 6px; font-size: 1em; font-weight: 500; }
  td.stock { white-space: nowrap; text-align: right; }
  .badge { display: inline-block; margin-left: 6px; padding: 1px 8px; border-radius: 10px;
    font-size: 0.8em; color: var(--text-primary-color, #fff); background: var(--warning-color, #f57c00); }
  .badge.count { background: var(--error-color, #db4437); }
  .hint { color: var(--secondary-text-color); font-size: 0.9em; }
  form { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 4px 16px 12px; }
  form select, form input { font: inherit; padding: 6px 8px; border-radius: 4px; min-width: 0;
    border: 1px solid var(--divider-color); background: var(--card-background-color);
    color: var(--primary-text-color); }
  form input[type="number"] { width: 6em; }
  form input[name="count-amount"] { width: 8em; }
  form button.go { background: var(--primary-color); color: var(--text-primary-color, #fff);
    border: none; border-radius: 4px; padding: 7px 14px; font: inherit; cursor: pointer; }
  .spend { padding: 8px 16px 14px; border-top: 1px solid var(--divider-color); }
`;

const INPUTS = [
  "purchase-product", "purchase-packs", "purchase-amount", "purchase-price", "purchase-supplier",
  "purchase-date", "count-product", "count-amount", "count-date",
];

/** Stock of every tracked product, purchase history and spend, with purchase and count forms. */
class TurfManagerInventoryCard extends (globalThis.HTMLElement || class {}) {
  constructor() {
    super();
    this._data = null;
    this._error = null;
    this._confirming = null;
    this._busy = false;
    this._signature = undefined;
  }

  static getStubConfig() {
    return {};
  }

  setConfig(config) {
    this._config = { title: "", ...(config || {}) };
    if (!this.shadowRoot) {
      this.attachShadow({ mode: "open" });
      this.shadowRoot.addEventListener("click", (ev) => this._onClick(ev));
      // Enter in a field submits through the form's button, never a page navigation.
      this.shadowRoot.addEventListener("submit", (ev) => {
        ev.preventDefault();
        const button = ev.target.querySelector("button[data-action]");
        if (button) button.click();
      });
    }
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    const signature = stockSignature(hass);
    if (signature !== this._signature) {
      this._signature = signature;
      this._load();
    }
  }

  getCardSize() {
    return 6 + ((this._data && this._data.products.length) || 0);
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6 };
  }

  _locale() {
    return (this._hass && this._hass.locale && this._hass.locale.language) || undefined;
  }

  async _call(service, data, returnResponse = false) {
    const message = { type: "call_service", domain: DOMAIN, service, service_data: data };
    if (returnResponse) message.return_response = true;
    return this._hass.callWS(message);
  }

  async _load() {
    if (!this._hass || !this._config) return;
    try {
      const result = await this._call("get_inventory", {}, true);
      this._data = (result && result.response) || { products: [], records: [] };
      this._error = null;
    } catch (err) {
      this._error = (err && err.message) || String(err);
    }
    this._render();
  }

  _value(name) {
    const el = this.shadowRoot.querySelector(`[name="${name}"]`);
    return el ? String(el.value).trim() : "";
  }

  async _submit(service, data, clear) {
    this._busy = true;
    try {
      await this._call(service, data);
      this._error = null;
      for (const name of clear) {
        const el = this.shadowRoot.querySelector(`[name="${name}"]`);
        if (el) el.value = "";
      }
    } catch (err) {
      this._error = (err && err.message) || String(err);
    }
    this._busy = false;
    await this._load();
  }

  _purchase() {
    const data = { product: this._value("purchase-product") };
    const packs = this._value("purchase-packs");
    const amount = this._value("purchase-amount");
    if (Boolean(packs) === Boolean(amount)) {
      this._error = "Enter an amount or a number of packs (one of them).";
      this._render();
      return;
    }
    if (packs) data.packs = Number(packs);
    else data.amount = Number(amount);
    const price = this._value("purchase-price");
    if (price) data.price = Number(price);
    const supplier = this._value("purchase-supplier");
    if (supplier) data.supplier = supplier;
    const date = this._value("purchase-date");
    if (date && date !== localToday()) data.date = date;
    this._submit("log_purchase", data, ["purchase-packs", "purchase-amount", "purchase-price", "purchase-supplier", "purchase-date"]);
  }

  _count() {
    const amount = this._value("count-amount");
    if (!amount) {
      this._error = "Enter how much is left.";
      this._render();
      return;
    }
    const data = { product: this._value("count-product"), amount: Number(amount) };
    const date = this._value("count-date");
    if (date && date !== localToday()) data.date = date;
    this._submit("set_stock", data, ["count-amount", "count-date"]);
  }

  _onClick(ev) {
    const button = ev.target.closest("button");
    if (!button || this._busy || !this._hass) return;
    ev.preventDefault();
    const { action, value } = button.dataset;
    if (action === "purchase") return this._purchase();
    if (action === "count") return this._count();
    if (action === "delete") {
      this._confirming = null;
      this._submit("delete_inventory_record", { record_id: value }, []);
      return;
    }
    if (action === "ask-delete") this._confirming = value;
    else if (action === "cancel") this._confirming = null;
    else return;
    this._render();
  }

  _productRow(p) {
    let stock;
    if (p.stock === null || p.stock === undefined) {
      stock = `<span class="hint">Do a stock count</span>`;
    } else {
      stock = escapeHtml(formatAmount(p.stock, p.unit));
    }
    const badges =
      (p.low ? `<span class="badge">Low</span>` : "") +
      (p.count_needed ? `<span class="badge count">Count needed</span>` : "");
    const left =
      p.applications_left !== null && p.applications_left !== undefined
        ? `${p.applications_left} application${p.applications_left === 1 ? "" : "s"} left`
        : "";
    const counted = p.last_count ? `Counted ${p.last_count.date}` : "";
    const missed = (p.uncounted_applications || []).length;
    const uncounted = missed
      ? `${missed} application${missed === 1 ? "" : "s"} not counted (no rate or lawn area)`
      : "";
    const hint = [left, counted, uncounted].filter(Boolean).join(" · ");
    return `
      <tr class="product">
        <td class="what"><div class="summary">${escapeHtml(p.name)}${badges}</div>
          ${hint ? `<div class="details">${escapeHtml(hint)}</div>` : ""}</td>
        <td class="stock">${stock}</td>
      </tr>`;
  }

  _purchaseRow(record, currency, locale) {
    const entry = purchaseEntry(record, currency, locale);
    const id = escapeHtml(record.id);
    const actions =
      this._confirming === record.id
        ? `<button class="danger" data-action="delete" data-value="${id}">Delete</button>` +
          `<button data-action="cancel">Cancel</button>`
        : `<button data-action="ask-delete" data-value="${id}" title="Delete purchase" aria-label="Delete purchase">` +
          `<ha-icon icon="mdi:delete-outline"></ha-icon></button>`;
    return `
      <tr class="purchase">
        <td class="when">${escapeHtml(formatWhen(record, locale))}</td>
        <td class="what"><div class="summary">${escapeHtml(entry.summary)}</div>
          ${entry.purchase_details ? `<div class="details">${escapeHtml(entry.purchase_details)}</div>` : ""}</td>
        <td class="actions">${actions}</td>
      </tr>`;
  }

  _render() {
    if (!this.shadowRoot || !this._config) return;
    // Keep what was typed across re-renders.
    const typed = {};
    for (const name of INPUTS) {
      const el = this.shadowRoot.querySelector(`[name="${name}"]`);
      if (el) typed[name] = el.value;
    }
    const locale = this._locale();
    const error = this._error ? `<div class="message error">${escapeHtml(this._error)}</div>` : "";
    const title = this._config.title ? ` header="${escapeHtml(this._config.title)}"` : "";
    let body;
    if (this._data === null) {
      body = this._error ? "" : `<div class="message">Loading…</div>`;
    } else if (!this._data.products.length && !(this._data.records || []).length) {
      body =
        `<div class="message">No product's stock is tracked yet. Give a product a pack unit under ` +
        `Settings → Devices &amp; services → Turf Manager, then do a stock count here.</div>`;
    } else {
      const products = this._data.products;
      const options = products
        .map((p) => `<option value="${escapeHtml(p.product_id)}">${escapeHtml(p.name)}</option>`)
        .join("");
      const purchases = (this._data.records || [])
        .filter((r) => r.type === "purchase")
        .slice()
        .reverse();
      const currency = this._data.currency;
      const today = localToday();
      body =
        `<table><tbody>${products.map((p) => this._productRow(p)).join("")}</tbody></table>` +
        (products.length
          ? `<h3>Log a purchase</h3><form>` +
            `<select name="purchase-product" aria-label="Product">${options}</select>` +
            `<input name="purchase-packs" type="number" min="0" step="any" placeholder="Packs" aria-label="Packs">` +
            `<input name="purchase-amount" type="number" min="0" step="any" placeholder="or amount" aria-label="Amount">` +
            `<input name="purchase-price" type="number" min="0" step="any" placeholder="Price" aria-label="Price">` +
            `<input name="purchase-supplier" type="text" placeholder="Supplier" aria-label="Supplier">` +
            `<input name="purchase-date" type="date" max="${today}" aria-label="Date">` +
            `<button class="go" data-action="purchase">Log purchase</button></form>` +
            `<h3>Stock count</h3><form>` +
            `<select name="count-product" aria-label="Product">${options}</select>` +
            `<input name="count-amount" type="number" min="0" step="any" placeholder="Amount left" aria-label="Amount left">` +
            `<input name="count-date" type="date" max="${today}" aria-label="Date">` +
            `<button class="go" data-action="count">Save count</button></form>`
          : "") +
        `<h3>Purchases</h3>` +
        (purchases.length
          ? `<table><tbody>${purchases.map((r) => this._purchaseRow(r, currency, locale)).join("")}</tbody></table>`
          : `<div class="message">No purchases logged yet.</div>`) +
        `<div class="spend">Spent this season: <strong>${escapeHtml(formatMoney(this._data.spend_season || 0, currency, locale))}</strong></div>`;
    }
    this.shadowRoot.innerHTML =
      `<style>${INVENTORY_STYLES}</style><ha-card${title}>${error}${body}</ha-card>`;
    for (const [name, value] of Object.entries(typed)) {
      const el = this.shadowRoot.querySelector(`[name="${name}"]`);
      if (el) el.value = value;
    }
  }
}

if (globalThis.customElements && !customElements.get(INVENTORY_CARD_TYPE)) {
  customElements.define(INVENTORY_CARD_TYPE, TurfManagerInventoryCard);
}

if (globalThis.window) {
  window.customCards = window.customCards || [];
  if (!window.customCards.some((c) => c.type === CARD_TYPE)) {
    window.customCards.push({
      type: CARD_TYPE,
      name: "Turf Manager history",
      description: "A table of logged lawn care with filters and delete. Set device_id to show one lawn.",
    });
  }
  if (!window.customCards.some((c) => c.type === MIX_CARD_TYPE)) {
    window.customCards.push({
      type: MIX_CARD_TYPE,
      name: "Turf Manager mix",
      description: "The products in a lawn's application mix. Set entity to its Application mix sensor and device_id to the lawn.",
    });
  }
  if (!window.customCards.some((c) => c.type === INVENTORY_CARD_TYPE)) {
    window.customCards.push({
      type: INVENTORY_CARD_TYPE,
      name: "Turf Manager inventory",
      description: "Stock of tracked products, purchase history and season spend, with purchase and stock-count forms.",
    });
  }
}

if (typeof module !== "undefined") {
  module.exports = {
    generateDashboard,
    TurfManagerLogCard,
    TurfManagerMixCard,
    TurfManagerInventoryCard,
    escapeHtml,
    filterEntries,
    entryDetails,
    formatWhen,
  };
}
