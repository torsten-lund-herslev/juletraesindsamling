const roads = window.ROADS.map((road) => ({
  ...road,
  name: road.name
    .replace(/�/g, "æ")
    .replace(/Bjærn/g, "Bjørn")
    .replace(/Sk�rb�k/g, "Skærbæk"),
  town: road.town.replace(/�/g, "æ"),
}));

const config = window.APP_CONFIG || {};
let supabaseClient = null;
if (config.supabaseUrl && config.supabaseAnonKey) {
  if (!window.supabase || !window.supabase.createClient) {
    document.querySelector("#road-list").textContent =
      "Kan ikke indlæse databasebiblioteket. Kontroller internetforbindelsen og genindlæs siden.";
  } else {
    try {
      supabaseClient = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
    } catch (error) {
      document.querySelector("#road-list").textContent =
        "Kunne ikke forbinde til rutedatabasen: " + error.message;
    }
  }
}

const workerNameInput = document.querySelector("#worker-name");
const trailerCapacity = document.querySelector("#trailer-capacity");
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
trailerCapacity.value = localStorage.getItem("juletrae-trailer-capacity") || "0";
trailerCapacity.addEventListener("change", () => {
  localStorage.setItem("juletrae-trailer-capacity", trailerCapacity.value);
});

let assignments = {};
let selectedRoad = null;

function workerName() {
  return workerNameInput.value.trim() || "Navnløs hjælper";
}

async function loadAssignments() {
  if (!supabaseClient) {
    assignments = JSON.parse(localStorage.getItem("juletrae-demo") || "{}");
    return;
  }
  const { data, error } = await supabaseClient
    .from("road_assignments")
    .select("*");
  if (error) {
    document.querySelector("#road-list").textContent = "Kunne ikke hente ruter: " + error.message;
    return;
  }
  assignments = Object.fromEntries(data.map((item) => [item.road_id, item]));
}

function statusFor(road) {
  const assignment = assignments[road.id];
  if (!assignment) return "available";
  if (assignment.status === "completed") return "completed";
  if (assignment.worker_id === workerId) return "mine";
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
      state === "claimed" ? "Allerede valgt" :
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

  if (!supabaseClient) {
    assignments[road.id] = {
      road_id: road.id,
      worker_id: workerId,
      worker_name: workerName(),
      status: "claimed",
    };
    localStorage.setItem("juletrae-demo", JSON.stringify(assignments));
  } else {
    const { data, error } = await supabaseClient.rpc("claim_road", {
      p_road_id: road.id,
      p_worker_id: workerId,
      p_worker_name: workerName(),
    });
    if (error) {
      alert(error.message);
      await loadAssignments();
      renderRoads();
      return;
    }
    assignments[road.id] = data;
  }
  selectedRoad = road;
  renderRoads();
  openRoad(road);
  startGps();
}

function openRoad(road) {
  selectedRoad = road;
  document.querySelector("#dialog-title").textContent = road.name;
  let ticketText = `${road.town} · Rute ${road.route} · ${road.tickets} sedler`;
  if (Number(trailerCapacity.value) > 0) {
    const nearby = roads.find((candidate) =>
      candidate.id !== road.id &&
      candidate.town === road.town &&
      candidate.route === road.route &&
      statusFor(candidate) === "available"
    );
    if (nearby) {
      ticketText += `\nForslag i nærheden: ${nearby.name} (${nearby.tickets} sedler)`;
    }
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
  if (!supabaseClient) {
    assignments[selectedRoad.id].status = "completed";
    assignments[selectedRoad.id].completed_at = new Date().toISOString();
    localStorage.setItem("juletrae-demo", JSON.stringify(assignments));
  } else {
    const position = await getPosition();
    const { error } = await supabaseClient
      .from("road_assignments")
      .update({
        status: "completed",
        completed_at: new Date().toISOString(),
        last_lat: position?.coords.latitude || null,
        last_lng: position?.coords.longitude || null,
      })
      .eq("road_id", selectedRoad.id)
      .eq("worker_id", workerId);
    if (error) alert(error.message);
  }
  await loadAssignments();
  renderRoads();
  dialog.close();
});

releaseButton.addEventListener("click", async () => {
  if (!selectedRoad) return;
  if (!supabaseClient) {
    delete assignments[selectedRoad.id];
    localStorage.setItem("juletrae-demo", JSON.stringify(assignments));
  } else {
    const { error } = await supabaseClient.rpc("release_road", {
      p_road_id: selectedRoad.id,
      p_worker_id: workerId,
    });
    if (error) alert(error.message);
  }
  await loadAssignments();
  renderRoads();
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
    if (!supabaseClient) return;
    await supabaseClient
      .from("road_assignments")
      .update({
        last_lat: position.coords.latitude,
        last_lng: position.coords.longitude,
        last_seen_at: new Date().toISOString(),
      })
      .eq("worker_id", workerId)
      .eq("status", "claimed");
  }, () => {}, {
    enableHighAccuracy: true,
    maximumAge: 30000,
  });
}

document.querySelector("#admin-button").addEventListener("click", () => {
  const pin = prompt("Admin PIN");
  if (pin !== config.adminPin) {
    alert("Forkert PIN.");
    return;
  }
  document.querySelector("#selection-section").hidden = true;
  document.querySelector("#worker-section").hidden = true;
  document.querySelector("#admin-section").hidden = false;
  renderAdminMap();
});

document.querySelector("#close-admin").addEventListener("click", () => {
  document.querySelector("#admin-section").hidden = true;
  document.querySelector("#worker-section").hidden = false;
  document.querySelector("#selection-section").hidden = false;
});

function renderAdminMap() {
  if (!window.L) return;
  const mapElement = document.querySelector("#map");
  const map = window.L.map(mapElement).setView([55.47, 9.57], 11);
  window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap-bidragsydere",
  }).addTo(map);

  Object.values(assignments).forEach((assignment) => {
    if (assignment.last_lat && assignment.last_lng) {
      const color = assignment.status === "completed" ? "#16a34a" : "#2563eb";
      window.L.circleMarker([assignment.last_lat, assignment.last_lng], {
        radius: 8,
        color,
        fillColor: color,
        fillOpacity: 0.8,
      }).addTo(map).bindPopup(`${assignment.worker_name}<br>${assignment.status}`);
    }
  });
  document.querySelector("#admin-status").textContent =
    `${Object.keys(assignments).length} aktive eller afsluttede ruter`;
}

function initTowns() {
  [...new Set(roads.map((road) => road.town))]
    .sort((a, b) => a.localeCompare(b, "da"))
    .forEach((town) => {
      const option = document.createElement("option");
      option.value = town;
      option.textContent = town;
      townFilter.append(option);
    });
}

townFilter.addEventListener("change", renderRoads);
statusFilter.addEventListener("change", renderRoads);

initTowns();
if (supabaseClient || (!config.supabaseUrl || !config.supabaseAnonKey)) {
  loadAssignments().then(renderRoads).catch((error) => {
    document.querySelector("#road-list").textContent =
      "Kunne ikke indlæse ruter: " + error.message;
  });
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
