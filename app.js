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

// Shared helper password. Remembered on this phone so helpers only type it
// once; the database checks it on every call.
const PASSWORD_KEY = "juletrae-password";
let userPassword = localStorage.getItem(PASSWORD_KEY);
let loggedIn = !supabaseConfigured;

// Everyone is logged out this long after logging in, so nobody forgets.
const SESSION_MS = 4 * 60 * 60 * 1000;
const LOGIN_TIME_KEY = "juletrae-login-time";
const AUTO_LOGOUT_KEY = "juletrae-auto-logout";
let adminSince = null;

function sessionExpired() {
  const loginTime = Number(localStorage.getItem(LOGIN_TIME_KEY));
  return [userPassword && loginTime, adminSince].some(
    (since) => since && Date.now() - since >= SESSION_MS
  );
}

// The reload stops GPS and timers and wipes everything held in memory.
function endSession({ automatic }) {
  stopGps();
  if (automatic) {
    // Keep the helper id and name, so a helper who is still driving can log in
    // again and finish their routes.
    localStorage.removeItem(PASSWORD_KEY);
    localStorage.removeItem(LOGIN_TIME_KEY);
    sessionStorage.setItem(AUTO_LOGOUT_KEY, "1");
  } else {
    Object.keys(localStorage)
      .filter((key) => key.startsWith("juletrae-"))
      .forEach((key) => localStorage.removeItem(key));
  }
  location.reload();
}

function checkSession() {
  if (!sessionExpired()) return true;
  endSession({ automatic: true });
  return false;
}

async function rpc(name, params) {
  try {
    return await supabaseRequest(`rpc/${name}`, {
      method: "POST",
      body: JSON.stringify(params),
    });
  } catch (error) {
    // The password was changed or is wrong: send the helper back to login.
    if (error.message === "Forkert adgangskode") showLogin();
    throw error;
  }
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
      : await rpc("list_assignments", {
          p_password: userPassword,
          p_worker_id: workerId,
        });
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
      state === "completed" ? `Afsluttet af ${assignments[road.id].worker_name}` :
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
        p_password: userPassword,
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
  gpsDenied = false; // choosing a route is a good time to ask again
  startGps();
  openRoad(road);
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
  // Already open after claiming. Some browsers throw if it is opened twice.
  if (!dialog.open) dialog.showModal();
}

directionsButton.addEventListener("click", () => {
  if (!selectedRoad) return;
  const coordinates = roadCoordinates(selectedRoad);
  const query = coordinates
    ? coordinates.join(",")
    : encodeURIComponent(`${selectedRoad.name}, ${selectedRoad.town}, Danmark`);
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
        p_password: userPassword,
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
        p_password: userPassword,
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
let lastGpsSent = 0;
let lastFix = 0;
let gpsDenied = false;

function hasActiveRoute() {
  return Object.values(assignments).some((a) => a.is_mine && a.status === "claimed");
}

// Safari can stop reporting positions without an error, for example after the
// page is reloaded. Starting the watch again gets it going.
function keepGpsRunning() {
  if (!hasActiveRoute() || gpsDenied) return;
  if (gpsWatch !== null && Date.now() - lastFix > 25000) stopGps();
  startGps();
}

function showGpsStatus() {
  document.querySelector("#gps-status").textContent = gpsDenied
    ? "Appen har ikke adgang til din placering, så arrangøren kan ikke se din bil. Tillad placering for siden i telefonens indstillinger, og genindlæs siden."
    : "";
}

function stopGps() {
  if (gpsWatch === null) return;
  navigator.geolocation.clearWatch(gpsWatch);
  gpsWatch = null;
}

function startGps() {
  if (!navigator.geolocation || gpsWatch !== null) return;
  lastFix = Date.now();
  gpsWatch = navigator.geolocation.watchPosition(async (position) => {
    lastFix = Date.now();
    gpsDenied = false;
    showGpsStatus();
    if (!supabaseConfigured || !userPassword || !checkSession()) return;
    // At most one update every 20 seconds, to spare battery and the database.
    if (Date.now() - lastGpsSent < 20000) return;
    lastGpsSent = Date.now();
    try {
      await rpc("update_position", {
        p_password: userPassword,
        p_worker_id: workerId,
        p_lat: position.coords.latitude,
        p_lng: position.coords.longitude,
      });
    } catch (_) {}
  }, (error) => {
    // The 10 second timer tries again, unless the user has said no.
    stopGps();
    gpsDenied = error.code === error.PERMISSION_DENIED;
    showGpsStatus();
  }, {
    enableHighAccuracy: true,
    maximumAge: 10000,
  });
}

const pinDialog = document.querySelector("#pin-dialog");
const pinInput = document.querySelector("#pin-input");
const pinError = document.querySelector("#pin-error");
const pinSubmit = document.querySelector("#pin-submit");

document.querySelector("#admin-button").addEventListener("click", () => {
  if (adminPin) return;
  pinError.textContent = "";
  pinDialog.showModal();
  pinInput.focus();
});

document.querySelector("#pin-cancel").addEventListener("click", () => pinDialog.close());
pinDialog.addEventListener("close", () => {
  pinInput.value = "";
});

document.querySelector("#pin-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const pin = pinInput.value;
  if (!pin || pinSubmit.disabled) return;
  pinError.textContent = "";

  // Demo mode keeps data in this browser only, so any PIN opens admin there.
  if (supabaseConfigured) {
    pinSubmit.disabled = true;
    try {
      const ok = await rpc("verify_admin_pin", { p_admin_pin: pin });
      if (!pinDialog.open) return; // cancelled while waiting
      if (!ok) {
        pinError.textContent = "Forkert PIN. Prøv igen.";
        pinInput.select();
        return;
      }
    } catch (error) {
      pinError.textContent = "Kunne ikke tjekke PIN: " + error.message;
      return;
    } finally {
      pinSubmit.disabled = false;
    }
  }
  pinDialog.close();
  await openAdmin(pin);
});

async function openAdmin(pin) {
  adminPin = pin;
  adminSince = Date.now();
  await loadAssignments();
  document.body.classList.add("admin-mode");
  document.querySelector("#login-section").hidden = true;
  document.querySelector("#selection-section").hidden = true;
  document.querySelector("#worker-section").hidden = true;
  document.querySelector("#admin-section").hidden = false;
  chatButton.hidden = false;
  logoutButton.hidden = false;
  renderAdminRoadList();
  renderAdminMap();
  clearChat();
  await loadChat();
}

const logoutButton = document.querySelector("#logout-button");

// Always ask the database: the local list can be a few seconds old, and the
// admin list does not say which routes belong to this phone.
async function myActiveRoutes() {
  const list = loggedIn && supabaseConfigured
    ? await rpc("list_assignments", { p_password: userPassword, p_worker_id: workerId })
    : Object.values(assignments);
  return list.filter((a) => a.is_mine && a.status === "claimed");
}

// Logging out deletes the helper id, so routes in progress are released first.
// Otherwise nobody but the administrator could change them.
logoutButton.addEventListener("click", async () => {
  if (logoutButton.disabled) return;
  logoutButton.disabled = true;
  try {
    let active = [];
    let problem = "";
    try {
      active = await myActiveRoutes();
    } catch (error) {
      problem = error.message;
    }
    const count = active.length === 1 ? "1 rute" : `${active.length} ruter`;
    const question = active.length
      ? `Du har ${count} i gang. Hvis du logger ud, bliver de ledige igen for andre. Er du færdig med en rute, så marker den som afsluttet først.\n\nLog ud?`
      : "Log ud og slet appens data på denne telefon?";
    if (!problem && !confirm(question)) return;
    if (supabaseConfigured) {
      try {
        for (const route of active) {
          await rpc("release_road", {
            p_password: userPassword,
            p_road_id: route.road_id,
            p_worker_id: workerId,
          });
        }
      } catch (error) {
        problem = error.message;
      }
    }
    if (problem && !confirm(
      `Dine ruter kunne ikke frigives (${problem}). Logger du ud nu, kan kun arrangøren ændre dem.\n\nLog ud alligevel?`
    )) return;
    endSession({ automatic: false });
  } finally {
    logoutButton.disabled = false;
  }
});

document.querySelector("#close-admin").addEventListener("click", async () => {
  adminPin = null;
  adminSince = null;
  if (loggedIn) {
    await loadAssignments();
    renderRoads();
  }
  document.body.classList.remove("admin-mode");
  document.querySelector("#admin-section").hidden = true;
  clearChat();
  if (loggedIn) {
    showApp();
    await loadChat();
  } else {
    showLogin();
  }
});

document.querySelector("#reset-chat").addEventListener("click", async () => {
  if (!confirm("Slet alle beskeder i chatten for alle?")) return;
  if (!supabaseConfigured) {
    localStorage.removeItem(CHAT_DEMO_KEY);
    localStorage.removeItem(CHAT_READ_KEY);
  } else {
    try {
      await rpc("reset_chat", { p_admin_pin: adminPin });
    } catch (error) {
      alert(error.message);
      return;
    }
  }
  clearChat();
  document.querySelector("#admin-status").textContent = "Chatten er nulstillet.";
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
    adminMap = createMap(mapElement);
    adminMapMarkers = window.L.layerGroup().addTo(adminMap);
    // The section was just shown: let Leaflet measure it, then zoom to roads.
    setTimeout(() => {
      adminMap.invalidateSize();
      if (roadBounds.length) adminMap.fitBounds(roadBounds, { padding: [20, 20] });
    }, 0);
  } else {
    adminMapMarkers.clearLayers();
    adminMap.invalidateSize();
  }

  const town = document.querySelector("#admin-town-filter").value;
  addRoadMarkers(adminMapMarkers, town, { clickOpensRoad: false });
  addCarMarkers(adminMapMarkers, town);

  document.querySelector("#admin-status").textContent =
    `${Object.keys(assignments).length} aktive eller afsluttede ruter`;
}

// Same dot for a road on both maps: colour and text by status.
function roadMarkerInfo(road) {
  const roadStatus = statusFor(road);
  const assignment = assignments[road.id];
  return {
    color:
      roadStatus === "completed" ? "#16a34a" :
      roadStatus === "mine" ? "#2563eb" :
      roadStatus === "claimed" ? "#f97316" :
      "#dc2626",
    label:
      roadStatus === "completed" ? `Afsluttet af ${assignment.worker_name}` :
      roadStatus === "mine" ? "I gang - din rute" :
      roadStatus === "claimed" ? `I gang - ${assignment.worker_name}` :
      `Ledig · ${road.tickets} sedler`,
  };
}

function addRoadMarkers(layer, town, { clickOpensRoad }) {
  roads.forEach((road) => {
    if (town !== "all" && road.town !== town) return;
    const coordinates = roadCoordinates(road);
    if (!coordinates) return;
    const { color, label } = roadMarkerInfo(road);

    const marker = window.L.circleMarker(coordinates, {
      radius: 9,
      color: "#ffffff",
      weight: 2,
      fillColor: color,
      fillOpacity: 0.95,
    }).addTo(layer);

    marker.bindPopup(
      `${escapeHtml(road.name)}<br>${escapeHtml(road.town)}<br>${escapeHtml(label)}`
    );
    if (clickOpensRoad) marker.on("click", () => openRoad(road));
  });
}

const CAR_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M18.92 6.01C18.72 5.42 18.16 5 17.5 5h-11c-.66 0-1.21.42-1.42 1.01L3 12v8c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1h12v1c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-8l-2.08-5.99zM6.5 16c-.83 0-1.5-.67-1.5-1.5S5.67 13 6.5 13s1.5.67 1.5 1.5S7.33 16 6.5 16zm11 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zM5 11l1.5-4.5h11L19 11H5z"/></svg>';

// A car for each helper with a route in progress, at their last GPS position.
// A helper with several routes shares one position, so group by position.
function addCarMarkers(layer, town) {
  const cars = new Map();
  roads.forEach((road) => {
    const a = assignments[road.id];
    if (!a || a.status !== "claimed" || a.last_lat == null || a.last_lng == null) return;
    if (town !== "all" && road.town !== town) return;
    const key = `${a.worker_name}|${a.last_lat}|${a.last_lng}`;
    if (!cars.has(key)) cars.set(key, { ...a, roadNames: [] });
    cars.get(key).roadNames.push(road.name);
  });

  cars.forEach((car) => {
    const seen = car.last_seen_at ? new Date(car.last_seen_at) : null;
    const minutes = seen ? Math.round((Date.now() - seen) / 60000) : null;
    const stale = minutes === null || minutes > 15;
    const icon = window.L.divIcon({
      className: "",
      html: `<div class="car-marker${stale ? " stale" : ""}">${CAR_SVG}</div>`,
      iconSize: [30, 30],
      iconAnchor: [15, 15],
      popupAnchor: [0, -15],
    });
    const seenText = seen
      ? `Sidst set kl. ${seen.toLocaleTimeString("da-DK", { hour: "2-digit", minute: "2-digit" })}` +
        ` (${minutes} min siden)`
      : "Ukendt tidspunkt";
    window.L.marker([car.last_lat, car.last_lng], { icon, zIndexOffset: 1000 })
      .addTo(layer)
      .bindPopup(
        `<b>${escapeHtml(car.worker_name)}</b><br>` +
        `${car.roadNames.map(escapeHtml).join(", ")}<br>${escapeHtml(seenText)}`
      );
  });
}

// Coordinates are stored in roads.js (a point on each road, from
// OpenStreetMap). Older versions geocoded in the browser and cached the
// results here; those were often wrong, so drop them.
localStorage.removeItem("juletrae-road-coordinates");

function roadCoordinates(road) {
  return road.lat != null && road.lng != null ? [road.lat, road.lng] : null;
}

const roadBounds = roads
  .map(roadCoordinates)
  .filter(Boolean);

function createMap(element) {
  const map = window.L.map(element);
  if (roadBounds.length) {
    map.fitBounds(roadBounds, { padding: [20, 20] });
  } else {
    map.setView([55.54, 9.61], 12);
  }
  window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap-bidragsydere",
  }).addTo(map);
  return map;
}

function renderPublicMap() {
  if (!window.L) return;
  const mapElement = document.querySelector("#public-map");
  if (!publicMap) {
    publicMap = createMap(mapElement);
    publicMapMarkers = window.L.layerGroup().addTo(publicMap);
  } else {
    publicMapMarkers.clearLayers();
  }

  // The map always shows every road, so everyone can see what is in progress
  // and done and by whom. The status filter only applies to the list.
  addRoadMarkers(publicMapMarkers, townFilter.value, { clickOpensRoad: true });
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
document.querySelector("#admin-town-filter").addEventListener("change", renderAdminRoadList);
document.querySelector("#admin-town-filter").addEventListener("change", renderAdminMap);
document.querySelector("#admin-status-filter").addEventListener("change", renderAdminRoadList);

function showLogin() {
  loggedIn = false;
  userPassword = null;
  localStorage.removeItem(PASSWORD_KEY);
  localStorage.removeItem(LOGIN_TIME_KEY);
  stopGps();
  if (adminPin) return; // stay in admin; login shows when admin closes
  chatDialog.close();
  chatButton.hidden = true;
  logoutButton.hidden = true;
  document.querySelector("#worker-section").hidden = true;
  document.querySelector("#selection-section").hidden = true;
  document.querySelector("#login-section").hidden = false;
  document.querySelector("#login-password").focus();
}

function showApp() {
  document.querySelector("#login-section").hidden = true;
  document.querySelector("#worker-section").hidden = false;
  document.querySelector("#selection-section").hidden = false;
  chatButton.hidden = false;
  logoutButton.hidden = false;
  // The map is created here, once it is visible, so it gets the right size.
  renderPublicMap();
}

async function refresh() {
  await loadAssignments();
  renderRoads();
  renderPublicMap();
  // Keep sending the position after a reload while a route is in progress.
  keepGpsRunning();
  await loadChat();
}

async function checkPassword(password) {
  return rpc("verify_user_password", { p_password: password });
}

document.querySelector("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = document.querySelector("#login-password");
  const error = document.querySelector("#login-error");
  error.textContent = "";
  try {
    if (!(await checkPassword(input.value))) {
      error.textContent = "Forkert adgangskode. Prøv igen.";
      input.select();
      return;
    }
  } catch (err) {
    error.textContent = "Kunne ikke logge ind: " + err.message;
    return;
  }
  userPassword = input.value;
  localStorage.setItem(PASSWORD_KEY, userPassword);
  localStorage.setItem(LOGIN_TIME_KEY, Date.now());
  loggedIn = true;
  input.value = "";
  showApp();
  await refresh();
});

document.querySelector("#help-button").addEventListener("click", () => {
  document.querySelector("#help-dialog").showModal();
});

// Chat -----------------------------------------------------------------------

const CHAT_READ_KEY = "juletrae-chat-read";
const CHAT_DEMO_KEY = "juletrae-chat-demo";
const chatButton = document.querySelector("#chat-button");
const chatUnread = document.querySelector("#chat-unread");
const chatDialog = document.querySelector("#chat-dialog");
const chatList = document.querySelector("#chat-messages");
const chatError = document.querySelector("#chat-error");
const chatInput = document.querySelector("#chat-input");
const chatSend = document.querySelector("#chat-send");

// Keyed by message id, so two overlapping fetches cannot show one twice.
const chatMessages = new Map();
let chatLastId = 0;
// Goes up on every clear, so replies to older requests can be ignored.
let chatVersion = 0;

function clearChat() {
  chatVersion += 1;
  chatMessages.clear();
  chatLastId = 0;
  renderChat();
  updateChatUnread();
}

async function fetchMessages(afterId) {
  if (!supabaseConfigured) {
    const sender = adminPin ? "admin" : workerId;
    return JSON.parse(localStorage.getItem(CHAT_DEMO_KEY) || "[]")
      .filter((message) => message.id > afterId)
      .map((message) => ({ ...message, is_mine: message.worker_id === sender }));
  }
  if (adminPin) {
    return rpc("admin_list_messages", { p_admin_pin: adminPin, p_after_id: afterId });
  }
  return rpc("list_messages", {
    p_password: userPassword,
    p_worker_id: workerId,
    p_after_id: afterId,
  });
}

async function loadChat() {
  if (!loggedIn && !adminPin) return;
  const version = chatVersion;
  const lastId = chatLastId;
  try {
    // Ask for the last known message again: if it is gone, the chat was reset.
    const messages = await fetchMessages(Math.max(lastId - 1, 0));
    if (version !== chatVersion || (!loggedIn && !adminPin)) return;
    chatError.textContent = "";
    if (lastId && !messages.some((message) => message.id === lastId)) {
      clearChat();
      await loadChat();
      return;
    }
    const added = messages.filter((message) => !chatMessages.has(message.id));
    added.forEach((message) => {
      chatMessages.set(message.id, message);
      chatLastId = Math.max(chatLastId, message.id);
    });
    if (added.length) renderChat();
    updateChatUnread();
  } catch (error) {
    if (version !== chatVersion) return;
    chatError.textContent = "Kunne ikke hente beskeder: " + error.message;
  }
}

function chatTime(value) {
  const date = new Date(value);
  const time = { hour: "2-digit", minute: "2-digit" };
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString("da-DK", time)
    : date.toLocaleString("da-DK", { day: "numeric", month: "short", ...time });
}

function renderChat() {
  // Follow new messages, unless the reader has scrolled up to older ones.
  const atBottom =
    chatList.scrollHeight - chatList.scrollTop - chatList.clientHeight < 40;
  chatList.replaceChildren();
  if (!chatMessages.size) {
    const empty = document.createElement("p");
    empty.textContent = "Ingen beskeder endnu.";
    chatList.append(empty);
    return;
  }
  [...chatMessages.values()].sort((a, b) => a.id - b.id).forEach((message) => {
    const item = document.createElement("div");
    item.className = message.is_mine ? "chat-message mine" : "chat-message";
    const name = document.createElement("b");
    name.textContent = message.worker_name + (message.is_mine ? " (dig)" : "");
    const time = document.createElement("small");
    time.textContent = chatTime(message.created_at);
    const body = document.createElement("p");
    body.textContent = message.body;
    item.append(name, time, body);
    chatList.append(item);
  });
  if (atBottom) chatList.scrollTop = chatList.scrollHeight;
}

function updateChatUnread() {
  if (chatDialog.open) localStorage.setItem(CHAT_READ_KEY, chatLastId);
  const lastRead = Number(localStorage.getItem(CHAT_READ_KEY)) || 0;
  const unread = [...chatMessages.values()].filter(
    (message) => !message.is_mine && message.id > lastRead
  ).length;
  chatUnread.hidden = !unread;
  chatUnread.textContent = unread > 99 ? "99+" : unread;
  chatUnread.setAttribute("aria-label", `${unread} nye beskeder`);
}

chatButton.addEventListener("click", () => {
  chatDialog.showModal();
  renderChat();
  chatList.scrollTop = chatList.scrollHeight;
  chatInput.focus();
  updateChatUnread();
  loadChat();
});

document.querySelector("#chat-close").addEventListener("click", () => chatDialog.close());

document.querySelector("#chat-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = chatInput.value.trim();
  if (!body || chatSend.disabled) return;
  if (!adminPin && !workerNameInput.value.trim()) {
    chatDialog.close();
    workerNameInput.focus();
    alert("Indtast dit navn først.");
    return;
  }

  chatSend.disabled = true;
  try {
    if (!supabaseConfigured) {
      const messages = JSON.parse(localStorage.getItem(CHAT_DEMO_KEY) || "[]");
      messages.push({
        id: (messages.at(-1)?.id || 0) + 1,
        worker_id: adminPin ? "admin" : workerId,
        worker_name: adminPin ? "Admin" : workerName(),
        body,
        created_at: new Date().toISOString(),
      });
      localStorage.setItem(CHAT_DEMO_KEY, JSON.stringify(messages));
    } else if (adminPin) {
      await rpc("admin_send_message", { p_admin_pin: adminPin, p_body: body });
    } else {
      await rpc("send_message", {
        p_password: userPassword,
        p_worker_id: workerId,
        p_worker_name: workerName(),
        p_body: body,
      });
    }
    chatInput.value = "";
    await loadChat();
    chatList.scrollTop = chatList.scrollHeight;
  } catch (error) {
    chatError.textContent = "Beskeden blev ikke sendt: " + error.message;
  } finally {
    chatSend.disabled = false;
    chatInput.focus();
  }
});

// Quick updates while the chat is open; otherwise the 10 second timer below
// keeps the unread count fresh.
setInterval(() => {
  if (chatDialog.open) loadChat();
}, 3000);

async function start() {
  if (!checkSession()) return;
  initTowns();
  if (sessionStorage.getItem(AUTO_LOGOUT_KEY)) {
    sessionStorage.removeItem(AUTO_LOGOUT_KEY);
    document.querySelector("#login-error").textContent =
      "Du er logget ud automatisk efter 4 timer. Log ind igen, hvis du stadig kører.";
  }
  // Logged in before the 4 hour limit existed: count from now.
  if (userPassword && !localStorage.getItem(LOGIN_TIME_KEY)) {
    localStorage.setItem(LOGIN_TIME_KEY, Date.now());
  }
  if (supabaseConfigured) {
    let ok = false;
    if (userPassword) {
      try {
        ok = await checkPassword(userPassword);
      } catch (_) {
        ok = true; // offline: keep the saved password and try again later
      }
    }
    if (!ok) {
      showLogin();
      return;
    }
    loggedIn = true;
  }
  showApp();
  await refresh();
}

start();

// Phones pause timers in the background, so also check when the app returns.
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !checkSession()) return;
  stopGps();
  keepGpsRunning();
});

// Logging out in one tab also logs out the others, so none keeps tracking.
window.addEventListener("storage", (event) => {
  if (event.key === PASSWORD_KEY && !event.newValue && userPassword) location.reload();
});

setInterval(async () => {
  if (!checkSession()) return;
  if (!loggedIn && !adminPin) return;
  if (!chatDialog.open) loadChat();
  await loadAssignments();
  if (loggedIn && !adminPin) {
    renderRoads();
    renderPublicMap();
  }
  keepGpsRunning();
  if (!document.querySelector("#admin-section").hidden) {
    renderAdminMap();
    renderAdminRoadList();
  }
}, 10000);

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
