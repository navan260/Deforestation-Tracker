/* =========================================================
   EnVel – Deforestation Monitor  |  Frontend Logic
   ========================================================= */

// ── Map initialisation ──────────────────────────────────────
const map = L.map("map", { zoomControl: true }).setView([-8.5, -63.9], 7);

// Esri World Topo Map (emphasises natural features, terrain, and vegetation)
L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}", {
  maxZoom: 19,
  attribution:
    'Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ, TomTom, Intermap, iPC, USGS, FAO, NPS, NRCAN, GeoBase, Kadaster NL, Ordnance Survey, Esri Japan, METI, Esri China (Hong Kong), and the GIS User Community',
}).addTo(map);

// ── Draw control ─────────────────────────────────────────────
const drawnItems = new L.FeatureGroup();
map.addLayer(drawnItems);

const drawControl = new L.Control.Draw({
  draw: {
    polygon: false,
    polyline: false,
    circle: false,
    circlemarker: false,
    marker: false,
    rectangle: {
      shapeOptions: {
        color: "#4ade80",
        weight: 2,
        fillColor: "#4ade80",
        fillOpacity: 0.08,
        dashArray: "6 4",
      },
    },
  },
  edit: {
    featureGroup: drawnItems,
    edit: false,
    remove: true,
  },
});
map.addControl(drawControl);

let currentRect = null;

map.on(L.Draw.Event.CREATED, (event) => {
  drawnItems.clearLayers();
  currentRect = event.layer;
  drawnItems.addLayer(currentRect);
  setStatus("ready", "Rectangle set — ready to run detection.");
});

map.on(L.Draw.Event.DELETED, () => {
  currentRect = null;
  setStatus("idle", "Rectangle cleared. Draw again or enter bbox manually.");
});

// ── DOM refs ─────────────────────────────────────────────────
const statusBar      = document.getElementById("statusBar");
const statusDot      = document.getElementById("statusDot");
const statusText     = document.getElementById("status");
const runBtn         = document.getElementById("runDetection");
const statsCard      = document.getElementById("statsCard");
const statPatches    = document.getElementById("statPatches");
const statThreshold  = document.getElementById("statThreshold");

const startDateInput     = document.getElementById("startDate");
const endDateInput       = document.getElementById("endDate");
const prevStartDateInput = document.getElementById("prevStartDate");
const prevEndDateInput   = document.getElementById("prevEndDate");
const thresholdInput     = document.getElementById("threshold");

const westInput  = document.getElementById("west");
const southInput = document.getElementById("south");
const eastInput  = document.getElementById("east");
const northInput = document.getElementById("north");

// ── Deforestation layer ───────────────────────────────────────
const deforestationLayer = L.geoJSON(null, {
  style: {
    color: "#dc2626",
    weight: 1.5,
    fillColor: "#dc2626",
    fillOpacity: 0.45,
  },
  onEachFeature: (_feature, layer) => {
    layer.bindTooltip("Deforested patch", {
      className: "leaflet-tooltip-dark",
      sticky: true,
    });
  },
}).addTo(map);

// ── Status helper ─────────────────────────────────────────────
/**
 * @param {"idle"|"ready"|"running"|"success"|"error"} state
 * @param {string} message
 */
function setStatus(state, message) {
  // Remove previous state classes
  statusBar.classList.remove(
    "status-bar--success", "status-bar--error", "status-bar--running"
  );

  if (state === "success") statusBar.classList.add("status-bar--success");
  if (state === "error")   statusBar.classList.add("status-bar--error");
  if (state === "running") statusBar.classList.add("status-bar--running");

  statusText.textContent = message;
}

// ── Bbox helpers ──────────────────────────────────────────────
function getBboxFromInputs() {
  const west  = parseFloat(westInput.value);
  const south = parseFloat(southInput.value);
  const east  = parseFloat(eastInput.value);
  const north = parseFloat(northInput.value);
  if ([west, south, east, north].some((v) => Number.isNaN(v))) return null;
  return [west, south, east, north];
}

function getBboxFromRect() {
  if (!currentRect) return null;
  const b = currentRect.getBounds();
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
}

function buildPayload() {
  const bbox = getBboxFromInputs() || getBboxFromRect();
  if (!bbox) throw new Error("Please draw a rectangle on the map or enter bounding box coordinates.");

  const payload = {
    bbox,
    start_date:       startDateInput.value,
    end_date:         endDateInput.value,
    prev_start_date:  prevStartDateInput.value,
    prev_end_date:    prevEndDateInput.value,
    ndvi_drop_threshold: parseFloat(thresholdInput.value),
  };

  if (!payload.start_date || !payload.end_date ||
      !payload.prev_start_date || !payload.prev_end_date) {
    throw new Error("Please select all four date values before running detection.");
  }
  return payload;
}

// ── Run detection ─────────────────────────────────────────────
runBtn.addEventListener("click", async () => {
  try {
    setStatus("running", "Querying Google Earth Engine — this may take 15–60 s…");
    runBtn.classList.add("is-loading");
    runBtn.disabled = true;
    deforestationLayer.clearLayers();
    statsCard.hidden = true;

    const payload  = buildPayload();
    const response = await fetch("http://localhost:8000/detect", {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify(payload),
    });

    if (!response.ok) {
      const err = await response.json().catch(() => ({ detail: "Unknown error" }));
      throw new Error(err.detail || "Detection request failed.");
    }

    const data = await response.json();
    const feats = data.feature_collection?.features ?? [];

    deforestationLayer.addData(data.feature_collection);
    if (feats.length) {
      const bounds = deforestationLayer.getBounds();
      if (bounds.isValid()) map.fitBounds(bounds, { padding: [40, 40] });
    }

    // Update stats card
    statPatches.textContent   = feats.length.toLocaleString();
    statThreshold.textContent = data.ndvi_drop_threshold.toFixed(2);
    statsCard.hidden = false;

    // Show Thumbnails
    if (data.thumbnails) {
      const section = document.getElementById("thumbnailsSection");
      const imgBefore = document.getElementById("imgBefore");
      const imgAfter = document.getElementById("imgAfter");
      const imgPatches = document.getElementById("imgPatches");

      section.hidden = false;
      
      const loadImg = (imgEl, url) => {
        imgEl.classList.remove("loaded");
        if (url) {
          imgEl.onload = () => imgEl.classList.add("loaded");
          imgEl.src = url;
        }
      };

      loadImg(imgBefore, data.thumbnails.before);
      loadImg(imgAfter, data.thumbnails.after);
      loadImg(imgPatches, data.thumbnails.patches);

      // Smooth scroll down to the images after a slight delay
      setTimeout(() => {
        section.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 500);
    }

    setStatus(
      "success",
      feats.length
        ? `Detection complete — ${feats.length} deforested patch${feats.length === 1 ? "" : "es"} found. Scroll down for imagery.`

        : "Detection complete — no significant deforestation detected in this region."
    );
  } catch (err) {
    setStatus("error", err.message);
  } finally {
    runBtn.classList.remove("is-loading");
    runBtn.disabled = false;
  }
});

// ── Default dates ─────────────────────────────────────────────
function setDefaultDates() {
  const today = new Date();

  // Recent: 2 months ago → yesterday
  const end   = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const start = new Date(today.getFullYear(), today.getMonth() - 2, 1);

  // Baseline: same period, one year prior
  const prevEnd   = new Date(end);   prevEnd.setFullYear(end.getFullYear() - 1);
  const prevStart = new Date(start); prevStart.setFullYear(start.getFullYear() - 1);

  startDateInput.value     = start.toISOString().slice(0, 10);
  endDateInput.value       = end.toISOString().slice(0, 10);
  prevStartDateInput.value = prevStart.toISOString().slice(0, 10);
  prevEndDateInput.value   = prevEnd.toISOString().slice(0, 10);
}

// ── Init ─────────────────────────────────────────────────────
setDefaultDates();
setStatus("idle", "Draw a rectangle to define the region of interest.");
