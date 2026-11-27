(() => {
  "use strict";

  // ============================================================
  // 1. 지도 초기화
  // ============================================================
  const map = L.map("map", {
    center: [36.5, 127.8],
    zoom: 7,
    zoomControl: true,
  });

  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap contributors",
    maxZoom: 18,
  }).addTo(map);

  const layerGroups = {
    nonOverlap: L.layerGroup().addTo(map),
    overlap: L.layerGroup().addTo(map),
    routes: L.layerGroup().addTo(map),
    stations: L.layerGroup().addTo(map),
    trains: L.layerGroup().addTo(map),
  };

  // ============================================================
  // 2. 상태 변수
  // ============================================================
  let appData = null;
  let activeTrains = [];
  let isRunning = true;
  let speedMultiplier = 30;
  let followedTrainName = null;
  let extraTrainSeq = 501;
  let lastFrameTime = performance.now();
  let lastUiUpdateTime = 0;

  // DOM 요소
  const el = {
    playPauseBtn: document.getElementById("playPauseBtn"),
    speedMultiplier: document.getElementById("speedMultiplier"),
    fitBoundsBtn: document.getElementById("fitBoundsBtn"),
    simStatusBadge: document.getElementById("simStatusBadge"),
    simStatusText: document.getElementById("simStatusText"),
    bufferSelect: document.getElementById("bufferSelect"),
    bufferLabelKm: document.getElementById("bufferLabelKm"),
    statTotalArea: document.getElementById("statTotalArea"),
    statOverlapArea: document.getElementById("statOverlapArea"),
    statNonOverlapArea: document.getElementById("statNonOverlapArea"),
    statOverlapRatio: document.getElementById("statOverlapRatio"),
    trainCountLabel: document.getElementById("trainCountLabel"),
    trainList: document.getElementById("trainList"),
    addTrainBtn: document.getElementById("addTrainBtn"),
    unfollowBtn: document.getElementById("unfollowBtn"),
    sidebar: document.getElementById("controlSidebar"),
    sidebarBackdrop: document.getElementById("sidebarBackdrop"),
    toggleSidebarBtn: document.getElementById("toggleSidebarBtn"),
    closeSidebarBtn: document.getElementById("closeSidebarBtn"),
    mapLegend: document.getElementById("mapLegend"),
    toggleLegendBtn: document.getElementById("toggleLegendBtn"),
    layerNonOverlap: document.getElementById("layerNonOverlap"),
    layerOverlap: document.getElementById("layerOverlap"),
    layerRoutes: document.getElementById("layerRoutes"),
    layerStations: document.getElementById("layerStations"),
    layerTrains: document.getElementById("layerTrains"),
  };

  // ============================================================
  // 3. 거리 및 연속 보간 계산 함수
  // ============================================================
  function getDistance(a, b) {
    const R = 6371000;
    const rad = Math.PI / 180;
    const dLat = (b[0] - a[0]) * rad;
    const dLon = (b[1] - a[1]) * rad;
    const lat1 = a[0] * rad;
    const lat2 = b[0] * rad;
    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  function getBearing(from, to) {
    const rad = Math.PI / 180;
    const lat1 = from[0] * rad;
    const lat2 = to[0] * rad;
    const dLon = (to[1] - from[1]) * rad;
    const y = Math.sin(dLon) * Math.cos(lat2);
    const x =
      Math.cos(lat1) * Math.sin(lat2) -
      Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
    return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  }

  function getRouteInfo(route) {
    const distances = [0];
    let total = 0;
    for (let i = 1; i < route.length; i++) {
      total += getDistance(route[i - 1], route[i]);
      distances.push(total);
    }
    return { distances, total };
  }

  function getPositionAndSegment(route, info, distance, direction) {
    const clamped = Math.max(0, Math.min(distance, info.total));
    for (let i = 1; i < route.length; i++) {
      if (clamped <= info.distances[i]) {
        const start = info.distances[i - 1];
        const length = info.distances[i] - start;
        const t = length === 0 ? 0 : (clamped - start) / length;
        const lat = route[i - 1][0] + (route[i][0] - route[i - 1][0]) * t;
        const lon = route[i - 1][1] + (route[i][1] - route[i - 1][1]) * t;
        const fromPt = direction === 1 ? route[i - 1] : route[i];
        const toPt = direction === 1 ? route[i] : route[i - 1];
        const bearing = getBearing(fromPt, toPt);
        return { latLng: [lat, lon], bearing };
      }
    }
    const last = route[route.length - 1];
    return { latLng: last, bearing: 0 };
  }

  // ============================================================
  // 4. 열차 아이콘 & 팝업
  // ============================================================
  function createTrainIcon(trainName, bearing, isFollowed) {
    // 🚄 이모지는 기본적으로 왼쪽을 향하므로 bearing에 맞춰 회전 보정
    const visualRotation = bearing - 270;
    const halo = isFollowed ? '<div class="train-marker-halo"></div>' : "";
    return L.divIcon({
      html: `
        <div class="train-marker-wrap">
          ${halo}
          <div class="train-emoji" style="transform: rotate(${visualRotation.toFixed(1)}deg);">🚄</div>
          <span class="train-label-pill">${trainName}</span>
        </div>
      `,
      className: "train-custom-icon",
      iconSize: [54, 42],
      iconAnchor: [27, 16],
    });
  }

  function buildPopupHtml(train) {
    const directionText = train.direction === 1 ? "정방향 (하행)" : "역방향 (상행)";
    const progressPct = ((train.distance / train.info.total) * 100).toFixed(1);
    return `
      <div style="min-width: 190px; font-family: 'Noto Sans KR', sans-serif;">
        <h4 style="margin: 0 0 6px; font-size: 14px;">🚄 ${train.name}</h4>
        <hr style="margin: 6px 0; border: 0; border-top: 1px solid #e2e8f0;" />
        <div style="font-size: 12px; line-height: 1.65;">
          <b>운행 노선:</b> ${train.railway}<br />
          <b>현재 속도:</b> ${train.speed.toFixed(1)} km/h<br />
          <b>진행 방향:</b> ${directionText}<br />
          <b>이동 거리:</b> ${(train.distance / 1000).toFixed(2)} / ${(train.info.total / 1000).toFixed(1)} km (${progressPct}%)
        </div>
        <div style="margin-top: 8px; font-size: 11px; color: #16a34a; font-weight: 600;">
          ● 연속 운행 중 (${speedMultiplier}x)
        </div>
      </div>
    `;
  }

  // ============================================================
  // 5. 백엔드 데이터 렌더링
  // ============================================================
  async function loadRailwayData(bufferMeters, preserveTrains = false) {
    const res = await fetch(`/api/railway-data?buffer=${encodeURIComponent(bufferMeters)}`);
    if (!res.ok) {
      throw new Error(`데이터 로드 실패: HTTP ${res.status}`);
    }
    const data = await res.json();
    appData = data;

    // 통계 및 범례 라벨 업데이트
    const km = (data.config.buffer_distance / 1000).toFixed(0);
    el.bufferLabelKm.textContent = km;
    document.querySelectorAll(".legend-km").forEach((node) => {
      node.textContent = km;
    });

    el.statTotalArea.textContent = `${data.stats.total_area_km2.toLocaleString()} km²`;
    el.statOverlapArea.textContent = `${data.stats.overlap_area_km2.toLocaleString()} km²`;
    el.statNonOverlapArea.textContent = `${data.stats.non_overlap_area_km2.toLocaleString()} km²`;
    el.statOverlapRatio.textContent = `${data.stats.overlap_ratio}%`;

    // 기존 버퍼/노선 레이어 초기화
    layerGroups.nonOverlap.clearLayers();
    layerGroups.overlap.clearLayers();
    layerGroups.routes.clearLayers();
    layerGroups.stations.clearLayers();

    // 파란색: 비중첩 영역
    L.geoJSON(data.non_overlap_geojson, {
      style: {
        fillColor: "#0066FF",
        color: "#0066FF",
        weight: 0.8,
        fillOpacity: 0.25,
      },
    })
      .bindTooltip(`철도 ${km}km 비중첩 영역`)
      .addTo(layerGroups.nonOverlap);

    // 빨간색: 2개 이상 중첩 영역
    L.geoJSON(data.overlap_geojson, {
      style: {
        fillColor: "#FF0000",
        color: "#FF0000",
        weight: 1.0,
        fillOpacity: 0.45,
      },
    })
      .bindTooltip(`2개 이상 철도 ${km}km 중첩 영역`)
      .addTo(layerGroups.overlap);

    // 철도 노선 & 정차역 마커
    const drawnStations = new Set();
    data.railways.forEach((rail) => {
      L.polyline(rail.coords, {
        color: rail.color,
        weight: 4,
        opacity: 0.9,
      })
        .bindTooltip(`${rail.name} (${rail.length_km} km)`)
        .addTo(layerGroups.routes);

      rail.coords.forEach((coord, idx) => {
        const stationName = rail.stations[idx] || `${rail.name} #${idx + 1}`;
        const key = `${stationName}:${coord[0].toFixed(3)},${coord[1].toFixed(3)}`;
        if (drawnStations.has(key)) return;
        drawnStations.add(key);

        L.circleMarker(coord, {
          radius: 5,
          fillColor: "#ffffff",
          color: "#0f172a",
          weight: 2,
          fillOpacity: 1,
        })
          .bindTooltip(stationName, { direction: "top" })
          .addTo(layerGroups.stations);
      });
    });

    if (!preserveTrains) {
      initTrains(data.trains);
      fitMapToBounds();
    }
  }

  function spawnTrain(seedTrain) {
    const info = getRouteInfo(seedTrain.route);
    const distance = info.total * seedTrain.initial_position;
    const { latLng, bearing } = getPositionAndSegment(
      seedTrain.route,
      info,
      distance,
      seedTrain.direction
    );

    const marker = L.marker(latLng, {
      icon: createTrainIcon(seedTrain.name, bearing, followedTrainName === seedTrain.name),
    }).addTo(layerGroups.trains);

    const trainObj = {
      name: seedTrain.name,
      railway: seedTrain.railway,
      color: seedTrain.color,
      route: seedTrain.route,
      info,
      distance,
      direction: seedTrain.direction,
      speed: seedTrain.speed || 140 + Math.random() * 100,
      bearing,
      marker,
      lastSpeedChange: performance.now(),
      lastPopupUpdate: 0,
      lastIconUpdate: 0,
    };

    marker.bindPopup(buildPopupHtml(trainObj));
    marker.on("click", () => selectTrain(trainObj.name));
    activeTrains.push(trainObj);
  }

  function initTrains(trainSeeds) {
    layerGroups.trains.clearLayers();
    activeTrains = [];
    trainSeeds.forEach(spawnTrain);
    renderTrainList();
  }

  function fitMapToBounds() {
    if (appData && appData.config && appData.config.bounds) {
      map.fitBounds(appData.config.bounds, { padding: [32, 32] });
    }
  }

  // ============================================================
  // 6. 사이드바 열차 카드 렌더링 & 추적
  // ============================================================
  function renderTrainList() {
    el.trainCountLabel.textContent = String(activeTrains.length);
    el.trainList.innerHTML = activeTrains
      .map((train) => {
        const pct = Math.min(100, Math.max(0, (train.distance / train.info.total) * 100));
        const dirText = train.direction === 1 ? "정방향 →" : "← 역방향";
        const isFollowing = followedTrainName === train.name;
        return `
          <div class="train-card ${isFollowing ? "following" : ""}" data-train="${train.name}">
            <div class="train-card-top">
              <div class="train-name-group">
                <span>🚄</span>
                <span>${train.name}</span>
              </div>
              <span class="route-badge" style="background:${train.color}">${train.railway}</span>
            </div>
            <div class="train-meta">
              <span class="js-speed">${train.speed.toFixed(0)} km/h</span>
              <span class="js-dir">${dirText}</span>
              <span class="js-dist">${(train.distance / 1000).toFixed(1)} km</span>
            </div>
            <div class="train-progress-track">
              <div class="train-progress-fill js-bar" style="width:${pct.toFixed(1)}%; background:${train.color}"></div>
            </div>
          </div>
        `;
      })
      .join("");

    el.trainList.querySelectorAll(".train-card").forEach((card) => {
      card.addEventListener("click", () => {
        selectTrain(card.dataset.train);
        if (window.innerWidth <= 767) {
          closeMobileSidebar();
        }
      });
    });
  }

  function updateTrainCardsDOM() {
    activeTrains.forEach((train) => {
      const card = el.trainList.querySelector(`[data-train="${train.name}"]`);
      if (!card) return;
      const pct = Math.min(100, Math.max(0, (train.distance / train.info.total) * 100));
      card.querySelector(".js-speed").textContent = `${train.speed.toFixed(0)} km/h`;
      card.querySelector(".js-dir").textContent = train.direction === 1 ? "정방향 →" : "← 역방향";
      card.querySelector(".js-dist").textContent = `${(train.distance / 1000).toFixed(1)} km`;
      card.querySelector(".js-bar").style.width = `${pct.toFixed(1)}%`;
    });
  }

  function selectTrain(trainName) {
    followedTrainName = followedTrainName === trainName ? null : trainName;
    el.unfollowBtn.classList.toggle("hidden", !followedTrainName);

    activeTrains.forEach((t) => {
      t.marker.setIcon(createTrainIcon(t.name, t.bearing, followedTrainName === t.name));
      if (t.name === followedTrainName) {
        map.panTo(t.marker.getLatLng(), { animate: true });
      }
    });

    el.trainList.querySelectorAll(".train-card").forEach((card) => {
      card.classList.toggle("following", card.dataset.train === followedTrainName);
    });
  }

  // ============================================================
  // 7. 60fps 연속 열차 이동 시뮬레이션 루프
  // ============================================================
  function animateSimulation(now) {
    const rawDelta = Math.min((now - lastFrameTime) / 1000, 0.1);
    lastFrameTime = now;

    if (isRunning && activeTrains.length > 0) {
      const simDelta = rawDelta * speedMultiplier;

      activeTrains.forEach((train) => {
        // 10~20초마다 속도 자연스럽게 변경 (100~250 km/h)
        if (now - train.lastSpeedChange > 10000 + Math.random() * 10000) {
          train.speed = 100 + Math.random() * 150;
          train.lastSpeedChange = now;
        }

        const speedMS = train.speed / 3.6;
        train.distance += speedMS * simDelta * train.direction;

        let directionFlipped = false;
        if (train.distance >= train.info.total) {
          train.distance = train.info.total - (train.distance - train.info.total);
          train.direction = -1;
          directionFlipped = true;
        } else if (train.distance <= 0) {
          train.distance = Math.abs(train.distance);
          train.direction = 1;
          directionFlipped = true;
        }

        const { latLng, bearing } = getPositionAndSegment(
          train.route,
          train.info,
          train.distance,
          train.direction
        );
        train.marker.setLatLng(latLng);

        // 회전 각도가 크게 변했거나 방향 전환 시 아이콘 갱신
        const angleDiff = Math.abs(bearing - train.bearing);
        if (directionFlipped || (angleDiff > 5 && now - train.lastIconUpdate > 250)) {
          train.bearing = bearing;
          train.marker.setIcon(
            createTrainIcon(train.name, bearing, followedTrainName === train.name)
          );
          train.lastIconUpdate = now;
        }

        if (followedTrainName === train.name) {
          map.panTo(latLng, { animate: false });
        }

        if (train.marker.isPopupOpen() && now - train.lastPopupUpdate > 250) {
          train.marker.setPopupContent(buildPopupHtml(train));
          train.lastPopupUpdate = now;
        }
      });

      // 사이드바 카드 수치 갱신 (약 6Hz)
      if (now - lastUiUpdateTime > 160) {
        updateTrainCardsDOM();
        lastUiUpdateTime = now;
      }
    }

    requestAnimationFrame(animateSimulation);
  }

  // ============================================================
  // 8. UI 이벤트 바인딩 (반응형 드로어, 레이어, 컨트롤)
  // ============================================================
  function openMobileSidebar() {
    el.sidebar.classList.add("open");
    el.sidebarBackdrop.classList.add("visible");
  }

  function closeMobileSidebar() {
    el.sidebar.classList.remove("open");
    el.sidebarBackdrop.classList.remove("visible");
  }

  el.toggleSidebarBtn.addEventListener("click", () => {
    if (el.sidebar.classList.contains("open")) {
      closeMobileSidebar();
    } else {
      openMobileSidebar();
    }
  });
  el.closeSidebarBtn.addEventListener("click", closeMobileSidebar);
  el.sidebarBackdrop.addEventListener("click", closeMobileSidebar);

  el.playPauseBtn.addEventListener("click", () => {
    isRunning = !isRunning;
    el.playPauseBtn.textContent = isRunning ? "일시정지" : "운행 재개";
    el.simStatusText.textContent = isRunning ? "연속 운행 중" : "일시정지됨";
    el.simStatusBadge.classList.toggle("paused", !isRunning);
  });

  el.speedMultiplier.addEventListener("change", (e) => {
    speedMultiplier = Number(e.target.value) || 30;
  });

  el.fitBoundsBtn.addEventListener("click", fitMapToBounds);

  el.bufferSelect.addEventListener("change", async (e) => {
    const radius = Number(e.target.value) || 5000;
    await loadRailwayData(radius, true);
  });

  el.addTrainBtn.addEventListener("click", () => {
    if (!appData || !appData.railways.length) return;
    const randomRail =
      appData.railways[Math.floor(Math.random() * appData.railways.length)];
    const newTrain = {
      name: `KTX-${extraTrainSeq++}`,
      railway: randomRail.name,
      color: randomRail.color,
      route: randomRail.coords,
      initial_position: Math.random(),
      direction: Math.random() < 0.5 ? -1 : 1,
      speed: 130 + Math.random() * 110,
    };
    spawnTrain(newTrain);
    renderTrainList();
  });

  el.unfollowBtn.addEventListener("click", () => {
    if (followedTrainName) {
      selectTrain(followedTrainName);
    }
  });

  el.toggleLegendBtn.addEventListener("click", () => {
    el.mapLegend.classList.toggle("collapsed");
    el.toggleLegendBtn.textContent = el.mapLegend.classList.contains("collapsed")
      ? "▸"
      : "▾";
  });

  function bindLayerToggle(checkbox, group) {
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) {
        map.addLayer(group);
      } else {
        map.removeLayer(group);
      }
    });
  }

  bindLayerToggle(el.layerNonOverlap, layerGroups.nonOverlap);
  bindLayerToggle(el.layerOverlap, layerGroups.overlap);
  bindLayerToggle(el.layerRoutes, layerGroups.routes);
  bindLayerToggle(el.layerStations, layerGroups.stations);
  bindLayerToggle(el.layerTrains, layerGroups.trains);

  window.addEventListener("resize", () => {
    map.invalidateSize();
    if (window.innerWidth > 767) {
      closeMobileSidebar();
    }
  });

  // ============================================================
  // 9. 초기 실행
  // ============================================================
  (async function boot() {
    try {
      const defaultBuffer = (window.APP_CONFIG && window.APP_CONFIG.defaultBuffer) || 5000;
      await loadRailwayData(defaultBuffer, false);
      lastFrameTime = performance.now();
      requestAnimationFrame(animateSimulation);
    } catch (err) {
      console.error(err);
      alert("철도 데이터를 불러오는 중 오류가 발생했습니다.");
    }
  })();
})();
