const roads = window.ROADS.map((road) => ({
  ...road,
  name: road.name
    .replace(/�/g, "æ")
    .replace(/Bjærn/g, "Bjørn")
    .replace(/Sk�rb�k/g, "Skærbæk"),
  town: road.town.replace(/�/g, "æ"),
}));

const config = window.APP_CONFIG || {};
const supabaseConfigured = Boolean(config.supabaseUrl && config.supabaseAnonKey);

// Worker names are typed by anyone, so they must never reach innerHTML
// (Leaflet popups render their string as HTML) without escaping.
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);
}

// Set only after the database has accepted the PIN; kept in memory only.
let adminPin = null;

function rpc(name, params) {
  return supabaseRequest(`rpc/${name}`, {
    method: "POST",
    body: JSON.stringify(params),
  });
}

async function supabaseRequest(path, options = {}) {
  const response = await fetch(`${config.supabaseUrl}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: config.supabaseAnonKey,
      Authorization: `Bearer ${config.supabaseAnonKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) {
    throw new Error(data?.message || `Supabase-fejl (${response.status})`);
  }
  return data;
}

const workerNameInput = document.querySelector("#worker-name");
const townFilter = document.querySelector("#town-filter");
const statusFilter = document.querySelector("#status-filter");
const roadList = document.querySelector("#road-list");
const dialog = document.querySelector("#road-dialog");
const directionsButton = document.querySelector("#directions-button");
const completeButton = document.querySelector("#complete-button");
const releaseButton = document.querySelector("#release-button");

let workerId = localStorage.getItem("juletrae-worker-id");
if (!workerId) {
  workerId = crypto.randomUUID();
  localStorage.setItem("juletrae-worker-id", workerId);
}
workerNameInput.value = localStorage.getItem("juletrae-worker-name") || "";
workerNameInput.addEventListener("change", () => {
  localStorage.setItem("juletrae-worker-name", workerNameInput.value.trim());
});
let assignments = {};
let selectedRoad = null;

function workerName() {
  return workerNameInput.value.trim() || "Navnløs hjælper";
}

async function loadAssignments() {
  if (!supabaseConfigured) {
    assignments = JSON.parse(localStorage.getItem("juletrae-demo") || "{}");
    Object.values(assignments).forEach((item) => {
      item.is_mine = item.worker_id === workerId;
    });
    return;
  }
  try {
    const data = adminPin
      ? await rpc("admin_list_assignments", { p_admin_pin: adminPin })
      : await rpc("list_assignments", { p_worker_id: workerId });
    assignments = Object.fromEntries(data.map((item) => [item.road_id, item]));
  } catch (error) {
    document.querySelector("#road-list").textContent =
      "Kunne ikke hente ruter: " + error.message;
  }
}

function statusFor(road) {
  const assignment = assignments[road.id];
  if (!assignment) return "available";
  if (assignment.status === "completed") return "completed";
  if (assignment.is_mine) return "mine";
  return "claimed";
}

function renderRoads() {
  const town = townFilter.value;
  const status = statusFilter.value;
  const visible = roads.filter((road) => {
    if (town !== "all" && road.town !== town) return false;
    const state = statusFor(road);
    if (status === "available" && state !== "available") return false;
    if (status === "mine" && state !== "mine") return false;
    return true;
  });

  roadList.replaceChildren();
  if (!visible.length) {
    const empty = document.createElement("p");
    empty.textContent = "Ingen ruter matcher valget.";
    roadList.append(empty);
    return;
  }

  visible.forEach((road) => {
    const button = document.createElement("button");
    button.type = "button";
    const state = statusFor(road);
    button.className = `road ${state}`;
    const name = document.createElement("span");
    name.textContent = road.name;
    const meta = document.createElement("small");
    const label =
      state === "completed" ? "Afsluttet" :
      state === "mine" ? "Din rute" :
      state === "claimed" ? `Arbejdes af ${assignments[road.id].worker_name}` :
      `${road.tickets} sedler`;
    meta.textContent = `${road.town} · Rute ${road.route} · ${label}`;
    name.append(meta);
    button.append(name);
    const arrow = document.createElement("span");
    arrow.textContent = "›";
    button.append(arrow);
    button.addEventListener("click", () => openRoad(road));
    roadList.append(button);
  });
}

async function claimRoad(road) {
  if (statusFor(road) !== "available") return;
  if (!workerNameInput.value.trim()) {
    workerNameInput.focus();
    alert("Indtast dit navn først.");
    return;
  }

  if (!supabaseConfigured) {
    assignments[road.id] = {
      road_id: road.id,
      worker_id: workerId,
      worker_name: workerName(),
      status: "claimed",
      is_mine: true,
    };
    localStorage.setItem("juletrae-demo", JSON.stringify(assignments));
  } else {
    try {
      const data = await rpc("claim_road", {
        p_road_id: road.id,
        p_worker_id: workerId,
        p_worker_name: workerName(),
      });
      assignments[road.id] = {
        road_id: data.road_id,
        worker_name: data.worker_name,
        status: data.status,
        claimed_at: data.claimed_at,
        completed_at: data.completed_at,
        is_mine: true,
      };
    } catch (error) {
      alert(error.message);
      await loadAssignments();
      renderRoads();
      return;
    }
  }
  selectedRoad = road;
  renderRoads();
  renderPublicMap();
  openRoad(road);
  startGps();
}

function openRoad(road) {
  selectedRoad = road;
  document.querySelector("#dialog-title").textContent = road.name;
  let ticketText = `${road.town} · Rute ${road.route} · ${road.tickets} sedler`;
  const assignment = assignments[road.id];
  if (assignment?.status === "claimed") {
    ticketText += `\nArbejdes på af: ${assignment.worker_name}`;
  } else if (assignment?.status === "completed") {
    ticketText += `\nAfsluttet af: ${assignment.worker_name}`;
  }
  document.querySelector("#dialog-tickets").textContent = ticketText;
  const state = statusFor(road);
  directionsButton.hidden = state !== "mine";
  completeButton.hidden = state !== "mine";
  releaseButton.hidden = state !== "mine";

  if (state === "available") {
    completeButton.hidden = true;
    releaseButton.hidden = true;
    directionsButton.hidden = true;
    const claimButton = document.createElement("button");
    claimButton.type = "button";
    claimButton.textContent = "Vælg denne rute";
    claimButton.addEventListener("click", () => claimRoad(road), { once: true });
    const existing = dialog.querySelector("[data-claim]");
    if (existing) existing.remove();
    claimButton.dataset.claim = "true";
    dialog.querySelector("form").append(claimButton);
  } else {
    const existing = dialog.querySelector("[data-claim]");
    if (existing) existing.remove();
  }
  dialog.showModal();
}

directionsButton.addEventListener("click", () => {
  if (!selectedRoad) return;
  const query = encodeURIComponent(`${selectedRoad.name}, ${selectedRoad.town}, Danmark`);
  window.open(`https://www.google.com/maps/dir/?api=1&destination=${query}&travelmode=driving`, "_blank");
});

completeButton.addEventListener("click", async () => {
  if (!selectedRoad) return;
  if (!supabaseConfigured) {
    assignments[selectedRoad.id].status = "completed";
    assignments[selectedRoad.id].completed_at = new Date().toISOString();
    localStorage.setItem("juletrae-demo", JSON.stringify(assignments));
  } else {
    const position = await getPosition();
    try {
      await rpc("complete_road", {
        p_road_id: selectedRoad.id,
        p_worker_id: workerId,
        p_lat: position?.coords.latitude ?? null,
        p_lng: position?.coords.longitude ?? null,
      });
    } catch (error) {
      alert(error.message);
    }
  }
  await loadAssignments();
  renderRoads();
  renderPublicMap();
  dialog.close();
});

releaseButton.addEventListener("click", async () => {
  if (!selectedRoad) return;
  if (!supabaseConfigured) {
    delete assignments[selectedRoad.id];
    localStorage.setItem("juletrae-demo", JSON.stringify(assignments));
  } else {
    try {
      await rpc("release_road", {
        p_road_id: selectedRoad.id,
        p_worker_id: workerId,
      });
    } catch (error) {
      alert(error.message);
    }
  }
  await loadAssignments();
  renderRoads();
  renderPublicMap();
  dialog.close();
});

function getPosition() {
  return new Promise((resolve) =>
    navigator.geolocation
      ? navigator.geolocation.getCurrentPosition(resolve, () => resolve(null), {
          enableHighAccuracy: true,
          timeout: 10000,
        })
      : resolve(null)
  );
}

let gpsWatch = null;
function startGps() {
  if (!navigator.geolocation || gpsWatch !== null) return;
  gpsWatch = navigator.geolocation.watchPosition(async (position) => {
    if (!supabaseConfigured) return;
    try {
      await rpc("update_position", {
        p_worker_id: workerId,
        p_lat: position.coords.latitude,
        p_lng: position.coords.longitude,
      });
    } catch (_) {}
  }, () => {}, {
    enableHighAccuracy: true,
    maximumAge: 30000,
  });
}

document.querySelector("#admin-button").addEventListener("click", async () => {
  const pin = prompt("Admin PIN");
  if (!pin) return;

  // Demo mode keeps data in this browser only, so any PIN opens admin there.
  if (supabaseConfigured) {
    try {
      const ok = await rpc("verify_admin_pin", { p_admin_pin: pin });
      if (!ok) {
        alert("Forkert PIN.");
        return;
      }
    } catch (error) {
      alert(error.message);
      return;
    }
  }
  adminPin = pin;
  await loadAssignments();
  document.body.classList.add("admin-mode");
  document.querySelector("#selection-section").hidden = true;
  document.querySelector("#worker-section").hidden = true;
  document.querySelector("#admin-section").hidden = false;
  renderAdminRoadList();
  renderAdminMap();
});

document.querySelector("#close-admin").addEventListener("click", async () => {
  adminPin = null;
  await loadAssignments();
  renderRoads();
  document.body.classList.remove("admin-mode");
  document.querySelector("#admin-section").hidden = true;
  document.querySelector("#worker-section").hidden = false;
  document.querySelector("#selection-section").hidden = false;
  renderPublicMap();
});

document.querySelector("#reset-roads").addEventListener("click", async () => {
  if (!confirm("Nulstil status og frigiv alle ruter?")) return;

  if (!supabaseConfigured) {
    assignments = {};
    localStorage.removeItem("juletrae-demo");
  } else {
    try {
      await rpc("reset_all_roads", { p_admin_pin: adminPin });
      await loadAssignments();
    } catch (error) {
      alert(error.message);
      return;
    }
  }
  renderRoads();
  renderAdminMap();
  renderPublicMap();
  renderAdminRoadList();
  document.querySelector("#admin-status").textContent =
    "Alle ruter er nulstillet.";
});

let adminMap = null;
let adminMapMarkers = null;

let publicMap = null;
let publicMapMarkers = null;

async function setAdminRoadStatus(road, status) {
  let workerName = "Administrator";
  const existing = assignments[road.id];

  if (status === "claimed") {
    workerName = prompt(
      "Hvem arbejder på denne rute?",
      existing?.worker_name && existing.worker_name !== "Administrator"
        ? existing.worker_name
        : ""
    );
    if (!workerName?.trim()) return;
  } else if (status === "completed" && existing?.worker_name) {
    workerName = existing.worker_name;
  }

  if (!supabaseConfigured) {
    if (status === "available") {
      delete assignments[road.id];
    } else {
      assignments[road.id] = {
        road_id: road.id,
        worker_id: existing?.worker_id || "admin",
        worker_name: workerName.trim(),
        status,
        completed_at: status === "completed" ? new Date().toISOString() : null,
      };
    }
    localStorage.setItem("juletrae-demo", JSON.stringify(assignments));
  } else {
    try {
      await rpc("set_admin_road_status", {
        p_admin_pin: adminPin,
        p_road_id: road.id,
        p_status: status,
        p_worker_name: workerName.trim(),
      });
      await loadAssignments();
    } catch (error) {
      alert(error.message);
      renderAdminRoadList();
      return;
    }
  }

  renderRoads();
  renderAdminRoadList();
  renderAdminMap();
  renderPublicMap();
}

function renderAdminRoadList() {
  const container = document.querySelector("#admin-road-list");
  container.replaceChildren();

  const town = document.querySelector("#admin-town-filter").value;
  const statusFilterValue = document.querySelector("#admin-status-filter").value;

  roads.forEach((road) => {
    if (town !== "all" && road.town !== town) return;
    const assignment = assignments[road.id];
    const status = assignment?.status || "available";
    if (statusFilterValue !== "all" && status !== statusFilterValue) return;
    const row = document.createElement("div");
    row.className = "admin-road-row";

    const details = document.createElement("div");
    details.textContent = road.name;
    const meta = document.createElement("small");
    meta.textContent =
      `${road.town} · Rute ${road.route} · ${road.tickets} sedler` +
      (assignment?.worker_name ? ` · ${assignment.worker_name}` : "");
    details.append(meta);

    const control = document.createElement("div");
    control.className = "admin-road-status";
    const select = document.createElement("select");
    [
      ["available", "Ledig"],
      ["claimed", "I gang"],
      ["completed", "Afsluttet"],
    ].forEach(([value, label]) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      option.selected = status === value;
      select.append(option);
    });
    select.addEventListener("change", () => setAdminRoadStatus(road, select.value));
    control.append(select);

    row.append(details, control);
    container.append(row);
  });
}

function renderAdminMap() {
  if (!window.L) return;
  const mapElement = document.querySelector("#map");
  if (!adminMap) {
    adminMap = window.L.map(mapElement).setView([55.47, 9.57], 11);
    window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap-bidragsydere",
    }).addTo(adminMap);
    adminMapMarkers = window.L.layerGroup().addTo(adminMap);
  } else {
    adminMapMarkers.clearLayers();
  }

  const town = document.querySelector("#admin-town-filter").value;
  const statusFilterValue = document.querySelector("#admin-status-filter").value;

  roads.forEach((road) => {
    if (town !== "all" && road.town !== town) return;
    const assignment = assignments[road.id];
    if (!assignment) return;
    if (statusFilterValue !== "all" && assignment.status !== statusFilterValue) return;

    const color =
      assignment.status === "completed" ? "#16a34a" : "#f97316";
    const statusLabel =
      assignment.status === "completed" ? "Afsluttet" : "I gang";
    const popup =
      `${escapeHtml(road.name)}<br>${escapeHtml(assignment.worker_name)}<br>${statusLabel}`;

    if (assignment.last_lat && assignment.last_lng) {
      window.L.circleMarker([assignment.last_lat, assignment.last_lng], {
        radius: 9,
        color: "#ffffff",
        weight: 2,
        fillColor: color,
        fillOpacity: 0.95,
      }).addTo(adminMapMarkers).bindPopup(popup);
    } else {
      locateRoadCoordinates(road).then((coordinates) => {
        if (!coordinates) return;
        const current = assignments[road.id];
        if (!current) return;
        const currentStatus = current.status === "completed" ? "Afsluttet" : "I gang";
        const currentColor = current.status === "completed" ? "#16a34a" : "#f97316";
        window.L.circleMarker(coordinates, {
          radius: 9,
          color: "#ffffff",
          weight: 2,
          fillColor: currentColor,
          fillOpacity: 0.95,
        }).addTo(adminMapMarkers).bindPopup(
          `${escapeHtml(road.name)}<br>${escapeHtml(current.worker_name)}<br>${currentStatus}`
        );
      });
    }
  });
  document.querySelector("#admin-status").textContent =
    `${Object.keys(assignments).length} aktive eller afsluttede ruter`;
}

const roadCoordinateCache = JSON.parse(
  localStorage.getItem("juletrae-road-coordinates") || "{}"
);

async function locateRoadCoordinates(road) {
  if (roadCoordinateCache[road.id]) {
    return roadCoordinateCache[road.id];
  }
  const townCenters = {
    Herslev: [55.497, 9.575],
    Taulov: [55.543, 9.615],
    Skærbæk: [55.560, 9.614],
  };
  const townFallback =
    townCenters[road.town] ||
    townCenters.Taulov;
  const jitterIndex = road.id % 12;
  const ring = Math.floor(jitterIndex / 4);
  const angle = (jitterIndex % 4) * (Math.PI / 2);
  const distance = 0.004 + ring * 0.003;
  const fallback = [
    townFallback[0] + Math.sin(angle) * distance,
    townFallback[1] + Math.cos(angle) * distance,
  ];
  try {
    const query = encodeURIComponent(`${road.name}, ${road.town}, Denmark`);
    const response = await fetch(
      `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=dk&q=${query}`,
      { headers: { Accept: "application/json" } }
    );
    if (!response.ok) return null;
    const results = await response.json();
    if (!results.length) return fallback;
    const coordinates = [Number(results[0].lat), Number(results[0].lon)];
    roadCoordinateCache[road.id] = coordinates;
    localStorage.setItem(
      "juletrae-road-coordinates",
      JSON.stringify(roadCoordinateCache)
    );
    return coordinates;
  } catch (_) {
    return fallback;
  }
}

function renderPublicMap() {
  if (!window.L) return;
  const mapElement = document.querySelector("#public-map");
  if (!publicMap) {
    publicMap = window.L.map(mapElement).setView([55.47, 9.57], 11);
    window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap-bidragsydere",
    }).addTo(publicMap);
    publicMapMarkers = window.L.layerGroup().addTo(publicMap);
  } else {
    publicMapMarkers.clearLayers();
  }

  const town = townFilter.value;
  const status = statusFilter.value;

  roads.forEach((road) => {
    if (town !== "all" && road.town !== town) return;
    const roadStatus = statusFor(road);
    if (status === "available" && roadStatus !== "available") return;
    if (status === "mine" && roadStatus !== "mine") return;

    const assignment = assignments[road.id];
    const color =
      roadStatus === "completed" ? "#16a34a" :
      roadStatus === "mine" || roadStatus === "claimed" ? "#f97316" :
      "#dc2626";
    const statusLabel =
      roadStatus === "completed" ? "Afsluttet" :
      roadStatus === "mine" ? "I gang - din rute" :
      roadStatus === "claimed" ? `I gang - ${assignment.worker_name}` :
      "Ledig";

    locateRoadCoordinates(road).then((coordinates) => {
      if (!coordinates) return;
      if (!publicMapMarkers) return;

      const marker = window.L.circleMarker(coordinates, {
        radius: 9,
        color: "#ffffff",
        weight: 2,
        fillColor: color,
        fillOpacity: 0.95,
      }).addTo(publicMapMarkers);

      marker.bindPopup(
        `${escapeHtml(road.name)}<br>${escapeHtml(road.town)}<br>${escapeHtml(statusLabel)}`
      );
      marker.on("click", () => openRoad(road));
    });
  });
  setTimeout(() => publicMap.invalidateSize(), 0);
}

function initTowns() {
  [...new Set(roads.map((road) => road.town))]
    .sort((a, b) => a.localeCompare(b, "da"))
    .forEach((town) => {
      const option = document.createElement("option");
      option.value = town;
      option.textContent = town;
      townFilter.append(option);

      const adminOption = document.createElement("option");
      adminOption.value = town;
      adminOption.textContent = town;
      document.querySelector("#admin-town-filter").append(adminOption);
    });
}

townFilter.addEventListener("change", renderRoads);
townFilter.addEventListener("change", renderPublicMap);
statusFilter.addEventListener("change", renderRoads);
statusFilter.addEventListener("change", renderPublicMap);
document.querySelector("#admin-town-filter").addEventListener("change", renderAdminRoadList);
document.querySelector("#admin-status-filter").addEventListener("change", renderAdminRoadList);

initTowns();
if (supabaseConfigured || (!config.supabaseUrl || !config.supabaseAnonKey)) {
  loadAssignments().then(renderRoads).catch((error) => {
    document.querySelector("#road-list").textContent =
      "Kunne ikke indlæse ruter: " + error.message;
  });
  loadAssignments().then(renderPublicMap);
}
renderPublicMap();

setInterval(async () => {
  await loadAssignments();
  renderRoads();
  renderPublicMap();
  if (!document.querySelector("#admin-section").hidden) {
    renderAdminMap();
    renderAdminRoadList();
  }
}, 10000);

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
