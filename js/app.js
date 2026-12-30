(() => {
  'use strict';

  const INITIAL_BOUNDS = [
    [-7.795, 112.29],
    [-7.285, 112.71]
  ];

  const NUMBER_FMT = new Intl.NumberFormat('id-ID');
  const KM_FMT = new Intl.NumberFormat('id-ID', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatNumber(n) {
    return Number.isFinite(n) ? NUMBER_FMT.format(Math.round(n)) : '-';
  }

  function formatKm(n) {
    return Number.isFinite(n) ? `${KM_FMT.format(n)} km` : '-';
  }

  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function classifyBufferZone(distanceKm) {
    if (distanceKm <= 5) {
      return { label: '≤ 5 km (Zona 1)', cls: 'zone-text-1', color: '#dc2626' };
    }
    if (distanceKm <= 10) {
      return { label: '5–10 km (Zona 2)', cls: 'zone-text-2', color: '#d97706' };
    }
    if (distanceKm <= 15) {
      return { label: '10–15 km (Zona 3)', cls: 'zone-text-3', color: '#c2410c' };
    }
    return { label: '> 15 km (Luar)', cls: 'zone-text-4', color: '#475569' };
  }

  // Logo fallback if missing
  const topbarLogo = document.getElementById('topbarLogo');
  if (topbarLogo) {
    topbarLogo.addEventListener('error', () => {
      const wrap = document.getElementById('logoWrap');
      if (wrap) {
        wrap.innerHTML = '<div class="topbar-logo-fallback" aria-hidden="true"><i class="fas fa-map-marked-alt"></i></div>';
      }
    });
  }

  // Initialize Leaflet Map
  const map = L.map('map', {
    zoomControl: false,
    maxZoom: 20,
    minZoom: 8
  }).fitBounds(INITIAL_BOUNDS);

  new L.Hash(map);
  map.attributionControl.setPrefix(
    '<a href="https://leafletjs.com" target="_blank" rel="noopener noreferrer">Leaflet</a>'
  );

  // Basemaps
  map.createPane('pane_basemap');
  map.getPane('pane_basemap').style.zIndex = 200;

  const basemaps = {
    satellite: L.tileLayer('https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', {
      pane: 'pane_basemap',
      maxZoom: 20,
      attribution: '© Google Satellite'
    }),
    osm: L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      pane: 'pane_basemap',
      maxZoom: 19,
      attribution: '© OpenStreetMap'
    }),
    topo: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
      pane: 'pane_basemap',
      maxZoom: 17,
      attribution: '© OpenTopoMap'
    })
  };
  let activeBasemapKey = 'satellite';
  basemaps.satellite.addTo(map);

  // Controls
  L.control.zoom({ position: 'topleft' }).addTo(map);
  L.control.locate({ position: 'topleft', locateOptions: { maxZoom: 17 } }).addTo(map);

  const measureControl = new L.Control.Measure({
    position: 'topleft',
    primaryLengthUnit: 'meters',
    secondaryLengthUnit: 'kilometers',
    primaryAreaUnit: 'sqmeters',
    secondaryAreaUnit: 'hectares'
  });
  measureControl.addTo(map);
  const measureToggle = document.querySelector('.leaflet-control-measure-toggle');
  if (measureToggle) {
    measureToggle.innerHTML = '<i class="fas fa-ruler" aria-hidden="true"></i>';
    measureToggle.setAttribute('title', 'Ukur jarak atau luas');
  }

  // Search control is mounted after SHP/GeoJSON layers are initialized below.

  // Metric Scale Bar
  L.control.scale({ position: 'bottomleft', imperial: false, metric: true }).addTo(map);

  // Live cursor coordinates
  const coordsReadout = document.getElementById('coordsReadout');
  map.on('mousemove', (e) => {
    if (coordsReadout) {
      coordsReadout.textContent = `Lat ${e.latlng.lat.toFixed(4)} · Lon ${e.latlng.lng.toFixed(4)}`;
    }
  });

  // Create ordered panes
  const panes = [
    ['pane_KemiringanLereng_1', 401],
    ['pane_WEIGHTEDOVL_2', 402],
    ['pane_BufferTPA_3', 403],
    ['pane_KotaMojokerto_4', 404],
    ['pane_AdministrasiKecamatan_5', 405],
    ['pane_DistanceLine', 409],
    ['pane_TPAMOJOKERTO_6', 410],
    ['pane_TPS_7', 411],
    ['pane_TPSEksisting_8', 412]
  ];
  for (const [name, z] of panes) {
    map.createPane(name);
    map.getPane(name).style.zIndex = z;
  }

  // State
  let choroplethEnabled = false;
  let activeKecLayer = null;
  let selectedKecName = null;
  let selectedTpsId = null;
  let distanceLineGroup = L.layerGroup().addTo(map);

  // Extract kecamatan density stats for choropleth scaling
  const kecFeatures = (window.json_AdministrasiKecamatan_5?.features || []);
  const mojokertoKecFeatures = kecFeatures.filter((f) => f.properties?.Kepadatan !== null && f.properties?.Kepadatan !== undefined);
  const kepValues = mojokertoKecFeatures.map((f) => Number(f.properties.Kepadatan)).filter(Number.isFinite);
  const minKep = Math.min(...kepValues);
  const maxKep = Math.max(...kepValues);

  const choroMinEl = document.getElementById('choroMin');
  const choroMaxEl = document.getElementById('choroMax');
  if (choroMinEl) choroMinEl.textContent = formatNumber(minKep);
  if (choroMaxEl) choroMaxEl.textContent = formatNumber(maxKep);

  function getChoroplethColor(kepadatan) {
    const val = Number(kepadatan);
    if (!Number.isFinite(val)) return '#cbd5e1';
    const ratio = (val - minKep) / (maxKep - minKep || 1);
    if (ratio >= 0.8) return '#0c4a6e';
    if (ratio >= 0.6) return '#0284c7';
    if (ratio >= 0.4) return '#38bdf8';
    if (ratio >= 0.2) return '#bae6fd';
    return '#e0f2fe';
  }

  // Layer Definitions & Defaults
  const layerOpacity = {
    lereng: 0.72,
    wo: 0.8,
    buffer: 0.22,
    kota: 0.18,
    kecamatan: 0.14,
    tpa: 1,
    rencanaTps: 1,
    tpsEksisting: 1
  };

  // 1. Kemiringan Lereng Raster
  const layerLereng = new L.imageOverlay(
    'data/KemiringanLereng_1.png',
    [[-7.779177918, 112.331908191], [-7.303180318, 112.663216322]],
    { pane: 'pane_KemiringanLereng_1', opacity: layerOpacity.lereng }
  ).addTo(map);

  // 2. Weighted Overlay Raster
  const layerWO = new L.imageOverlay(
    'data/WEIGHTEDOVL_2.png',
    [[-7.700873133, 112.331875132], [-7.303073133, 112.663375132]],
    { pane: 'pane_WEIGHTEDOVL_2', opacity: layerOpacity.wo }
  ).addTo(map);

  // 3. Buffer TPA
  const BUFFER_COLORS = {
    '1': { fill: '#eb0606', stroke: '#b91c1c', zone: 'Zona 1 (≤ 5.000 m)' },
    '2': { fill: '#f6ec3e', stroke: '#b45309', zone: 'Zona 2 (≤ 10.000 m)' },
    '3': { fill: '#e79970', stroke: '#9a3412', zone: 'Zona 3 (≤ 15.000 m)' }
  };

  function getBufferStyle(feature) {
    const id = String(feature.properties?.OBJECTID ?? '3');
    const c = BUFFER_COLORS[id] || BUFFER_COLORS['3'];
    return {
      pane: 'pane_BufferTPA_3',
      color: c.stroke,
      weight: 1.5,
      opacity: Math.min(1, layerOpacity.buffer + 0.35),
      fill: true,
      fillColor: c.fill,
      fillOpacity: layerOpacity.buffer
    };
  }

  const layerBuffer = new L.geoJson(window.json_BufferTPA_3, {
    pane: 'pane_BufferTPA_3',
    style: getBufferStyle,
    onEachFeature: (feature, layer) => {
      const dist = Number(feature.properties?.distance);
      const id = String(feature.properties?.OBJECTID ?? '');
      const zoneLabel = BUFFER_COLORS[id]?.zone || 'Buffer TPA';
      layer.bindPopup(`
        <div class="popup-card">
          <div class="popup-kicker">Buffer TPA Mojokerto</div>
          <div class="popup-title">${escapeHtml(zoneLabel)}</div>
          <table class="popup-table">
            <tr><th>Radius</th><td class="mono">${formatNumber(dist)} m</td></tr>
          </table>
        </div>
      `);
    }
  }).addTo(map);

  // 4. Kota Mojokerto
  function getKotaStyle() {
    return {
      pane: 'pane_KotaMojokerto_4',
      color: '#334155',
      weight: 1.5,
      dashArray: '4 3',
      opacity: Math.min(1, layerOpacity.kota + 0.5),
      fill: true,
      fillColor: '#64748b',
      fillOpacity: layerOpacity.kota
    };
  }

  const layerKota = new L.geoJson(window.json_KotaMojokerto_4, {
    pane: 'pane_KotaMojokerto_4',
    style: getKotaStyle,
    onEachFeature: (feature, layer) => {
      const kec = feature.properties?.WADMKC || '-';
      const kel = feature.properties?.NAMOBJ || '-';
      layer.bindPopup(`
        <div class="popup-card">
          <div class="popup-kicker">Kota Mojokerto</div>
          <div class="popup-title">${escapeHtml(kec)}</div>
          <table class="popup-table">
            <tr><th>Kelurahan</th><td>${escapeHtml(kel)}</td></tr>
            <tr><th>Wilayah</th><td>Kotamadya Mojokerto</td></tr>
          </table>
        </div>
      `);
    }
  }).addTo(map);

  // 5. Administrasi Kecamatan
  const kecLayerMap = new Map();

  function getKecStyle(feature) {
    const isMoj = feature.properties?.Kepadatan !== null && feature.properties?.Kepadatan !== undefined;
    const isSelected = selectedKecName && feature.properties?.Kecamatan === selectedKecName;
    if (choroplethEnabled && isMoj) {
      return {
        pane: 'pane_AdministrasiKecamatan_5',
        color: isSelected ? '#0f172a' : '#334155',
        weight: isSelected ? 2.5 : 1,
        opacity: 0.9,
        fill: true,
        fillColor: getChoroplethColor(feature.properties.Kepadatan),
        fillOpacity: Math.max(0.2, layerOpacity.kecamatan)
      };
    }
    return {
      pane: 'pane_AdministrasiKecamatan_5',
      color: isSelected ? '#0f766e' : '#1e293b',
      weight: isSelected ? 2.5 : 1.1,
      opacity: Math.min(1, Math.max(0.45, layerOpacity.kecamatan + 0.5)),
      fill: true,
      fillColor: isMoj ? '#0f766e' : '#94a3b8',
      fillOpacity: isSelected ? Math.max(0.25, layerOpacity.kecamatan) : (isMoj ? layerOpacity.kecamatan : layerOpacity.kecamatan * 0.4)
    };
  }

  const layerKecamatan = new L.geoJson(window.json_AdministrasiKecamatan_5, {
    pane: 'pane_AdministrasiKecamatan_5',
    style: getKecStyle,
    onEachFeature: (feature, layer) => {
      const p = feature.properties || {};
      const nama = p.Kecamatan || 'Tidak diketahui';
      const hasKep = p.Kepadatan !== null && p.Kepadatan !== undefined;
      const luas = Number(p.Luas);
      const kep = Number(p.Kepadatan);

      if (hasKep) {
        kecLayerMap.set(nama, layer);
      }

      const popupRows = [];
      if (p.WADMKK) {
        popupRows.push(`<tr><th>Kabupaten</th><td>${escapeHtml(p.WADMKK)}</td></tr>`);
      }
      if (hasKep) {
        popupRows.push(`<tr><th>Kepadatan</th><td class="mono">${formatNumber(kep)} jiwa/km²</td></tr>`);
      }
      if (p.Luas !== null && p.Luas !== undefined) {
        popupRows.push(`<tr><th>Luas Wilayah</th><td class="mono">${formatNumber(luas)} ha</td></tr>`);
      }

      layer.bindPopup(`
        <div class="popup-card">
          <div class="popup-kicker">${hasKep ? 'Kecamatan · Kab. Mojokerto' : 'Wilayah Perbatasan'}</div>
          <div class="popup-title">${escapeHtml(nama)}</div>
          <table class="popup-table">${popupRows.join('')}</table>
        </div>
      `);

      layer.on({
        mouseover: (e) => {
          const target = e.target;
          if (target !== activeKecLayer) {
            target.setStyle({ weight: 2, color: '#0f766e' });
          }
        },
        mouseout: (e) => {
          layerKecamatan.resetStyle(e.target);
        }
      });
    }
  }).addTo(map);

  // Embedded PNG icons so TPA (A) and TPS (S) always render on GitHub Pages and local server
  const ICON_TPA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAD8AAAA9CAYAAAAal7HUAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAAEnQAABJ0Ad5mH3gAAARRSURBVGhD7Zs9cuowFIUPby32MBQsQOzAzCuoUqaUWyhSUqVMYVq7fGUqioy9A7yAFAxj78XvCoQtG+P4R8Yw5JtosIEkHEn3nitpGCUEnpQ/8vEp+RX/rDy1+I4JL0Zgf2Ar7zBZwF1a8uYBEOJb43PRcUpjiRPJ1x6ATtM+2Hry6kyIz69YXj8AshNa4Cc8N+rnxumVx6C1+MhhJcJPjT+I+pbTPsbXZyivL/G2gbzSRYw4pibvtCE7oRmRk7DCaOebpsRH/4ezwt9mXFtSbSXe54UPVNJY109Y2cF6OreF+GuJrti6Jb6qnCJa584lmsd8sEXR4Mrx0CX0o/31nCII95G8ak9D8TE27/WkC/QnPr00Ex9/oSLJX+K9Y9NTzcMmprzqgJz+tfgpDsta69i8QcJrsLAJYI/mabwz7mC9GMu7PIftHKs0Ojj8xEWb5U4c2Hide1Q0qzBwfwdXx/rp2AV1yC1ifuj5woKnc8UXRfQjmrzXRG3xOW9nTlL9OaLEUYuTO61364kvxF+dOM7nh2YxWqeIKjbWooNrx7yorc8YhiGvqmn1O5sZzFUTS8kg/c1ywbEL7oWLzZFmrengd9rM0Au5CWX2W3In4qlynGU2eivuQnxgm8jCnMFxaOn0I/Q+3we5SmtuIJ5G1Z5hNrvWRlBnO3P+YVleO11idixxZez3SN0lMLVzxqqV+IR95uuJx014zEGkpWatzw3EW3CTCFSeVrZkt0S9SkAfNxp541jkVLUh6E98vMFsNMJoZmMT3OdBRm/ig4/VaSkaelhtu2859UFP4sVInw2Y/PjtPg8vexJvwHJ3ZKMRfH+Nv8OE9I/0nPCoEywLRhycCp2+NvRa0rN4CoDAxsgU21ohwtUHLV9awBg452kg6UKb+DgIEBxbfnQNa4GsUhd7+efX5fmbsua/ynQN133Dy4V6A+MX6hTqHMY4Fk2rXVnpdUQtMy9PasSuDn24xE93c9T3l+zyFMvbY91a2BrTsIOraeRpBKbysgRjucNu58JKE1+E7EBmivFACbGHmP/GIZ3JAWxaudn2Jh8O8YHeJWETaDh+aIU28ebkHJAh0mM0ITIM4XkrzOdXkt10TPNmGLSJN5R5/30e+mifHTjwRXZwoTyv5dipJfqmvTlJrSg9QbXeEIndFrIprqTi+JBO+kHRJ94YU+oqQis2KnKWrgs3y3a54+fpUNmO6CHhEd+HY3VfToxs4BkGnPU6xZvIct6ezKwOw9mcQKN41etVuyuiePyANifQOu1L7a6I6vED2pxAq3jV7q6i2t/A9JPwiNTrC6g2N6THC/SKL/P6AvdicwK94lWvr7Q7wbA2J9A87Qt2J9frWQsUjx/W5gSaxat252FumjBzbZ4dSA5sc4LeEl4nlNwh4AuxJBK7Nuqz3WeO9i8Vxhsbr581Fi7TNXaVZ3MiTOhBnOicnjghwocedJzy/H6j8ll5YvHAf//JCrp/JLI1AAAAAElFTkSuQmCC';
  const ICON_TPS_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADoAAAA5CAYAAABnLziGAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAAEnQAABJ0Ad5mH3gAAAOqSURBVGhD7Zs9kpswFMefcxYYjwsfQNzAe4iU0HqLLVNtmQK3dpkyVYqMuAEcYAuPR9yFPIEwkmw+JIRhHP9234Bt1tYfvS+Bd1Ug8B/wTWyfnpfQZ+Ml9Nl4CX0YeQKHKIDVatVYEEGSi9ddwevofNAixCHwYdwaKWImDnPAvDOa/IGT2L0lg99/3U3rrELzy5fYu092ZmJvPIOE5kkEQSDFUGkBRIcEXIfSZAgXboXF5E78SBZScaQFNLz/nsKIwyDtEcqKmNQfTIpaE1MGGGJKseVxyahHqDoQEsYFpQzl4w+lBWO4RRsFi4vwejJr4yfVoUqk13VpqA9CGKkG42441Ukbe97aGFBHGYrtiFMSOxQ7HQOE1nB3RTe7I9omH7V6SoeREYmvWyiPnzAsxRFl5uQkZZEde7Jtl9lq7RVKlA+pBalJyujDtfc0tWmEIr0uZhSjXeVkmE0mlLtpWzLi5cbEaW3iUrcJhUqIumlTO9UOC5sBTGxDXJiHi5wPbIWaNfWeh7+V6eQHbU2pmf+eiSNRZvwL9r548CCcrV7YuRHSSUgh3d+eqKlxJtTfoCP2QWJgx5148FicCfX2KY/3bkv38Pi5rBgtNE8S99d3JmCk0Bz+fr7Bm48JJ4jgsGDB44QmP+GaTHG7nssvBzBOqP8B2EwAT0Mk/oB50swwxgnFero7ppBioqlLRr5Q9x2djGry5ABRgI2BH0EinlsSjoTypPQOpzJeT/Bpk5WwkcDWEkNBPHaMkdDqsmdQWqRMmwf7H/UIecSK67F8lqOotMOAGnSvtSzfO8UTQCkaA+t+Awv5cKQF8+1iG1c5MVVWM3Ijf9OM6+tScYC+wrFt4nXMXNfflPPFUa+i89nCxLTfKZ1P0/8S2Dy4idcxE+qtYSt24etyvUqfRL5YpcgunUNzx2E7e401TEY+3PbusiCQZo5BM6Eb/Mt5sc+62VmkHBRUbjnzz1wbhkI9WDe+C5fSd3dwTOsVyrHpjvILHiHYrpXYnQPjGW3WnRl03tVjZ97+lpC5MxFiLNRrphTzUXttlO99bhfgz+YxKpWYLpZUWjj2yQhpvyOtZuIlYC60pZa2s4xMbDGjUi29lhidZdVQjoXQeyVGY2GlhWMVo72XNhdWWjijklFbLV1aaeFYCZVr6emtWp/K9l26/bAU7GZUqaUZZJlm4pXxNdRhDa6WpaYMvc/Z/dWc6qsCYREqC3a+gMfn0ajDb268/nng2XgJfS4A/gHaixgG/T50vgAAAABJRU5ErkJggg==';

  function createPointIcon(imgUrl, altText, variant, size) {
    return L.divIcon({
      className: 'map-pin-wrapper',
      html: `<div class="map-pin-marker ${variant}"><img src="${imgUrl}" alt="${escapeHtml(altText)}" referrerpolicy="no-referrer" /></div>`,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
      popupAnchor: [0, -(size / 2) + 2]
    });
  }

  function setGroupMarkerOpacity(group, val) {
    group.eachLayer((layer) => {
      if (typeof layer.setOpacity === 'function') {
        layer.setOpacity(val);
      }
    });
  }

  // 6. TPA Mojokerto (with fixed local photo & fixed Latitude/Longitude!)
  const tpaFeature = window.json_TPAMOJOKERTO_6?.features?.[0];
  const tpaCoords = tpaFeature?.geometry?.coordinates || [112.502735, -7.546809];
  const TPA_LNG = Number(tpaCoords[0]);
  const TPA_LAT = Number(tpaCoords[1]);

  const layerTPA = new L.geoJson(window.json_TPAMOJOKERTO_6, {
    pane: 'pane_TPAMOJOKERTO_6',
    pointToLayer: (_feature, latlng) => L.marker(latlng, {
      pane: 'pane_TPAMOJOKERTO_6',
      icon: createPointIcon(ICON_TPA_URL, 'TPA', 'tpa', 34),
      opacity: layerOpacity.tpa
    }),
    onEachFeature: (_feature, layer) => {
      layer.bindPopup(`
        <img
          src="images/tpa-mojokerto.jpg"
          alt="Foto lokasi TPA Mojokerto"
          class="popup-photo"
          referrerpolicy="no-referrer"
          onerror="if(!this.dataset.tried){this.dataset.tried='1';this.src='gambartpa';}else{this.style.display='none';}"
        />
        <div class="popup-card">
          <div class="popup-kicker">Titik Acuan Utama</div>
          <div class="popup-title">TPA Mojokerto</div>
          <table class="popup-table">
            <tr><th>Latitude</th><td class="mono">${TPA_LAT.toFixed(6)}</td></tr>
            <tr><th>Longitude</th><td class="mono">${TPA_LNG.toFixed(6)}</td></tr>
            <tr><th>Objek</th><td>TPA Eksisting</td></tr>
          </table>
        </div>
      `, { maxWidth: 280 });
    }
  }).addTo(map);

  // 7. Rencana TPS (fixed label from "TPA" to "Rencana TPS")
  const tpsLayerMap = new Map();

  const layerRencanaTPS = new L.geoJson(window.json_TPS_7, {
    pane: 'pane_TPS_7',
    pointToLayer: (_feature, latlng) => L.marker(latlng, {
      pane: 'pane_TPS_7',
      icon: createPointIcon(ICON_TPS_URL, 'Rencana TPS', 'tps-rencana', 30),
      opacity: layerOpacity.rencanaTps
    }),
    onEachFeature: (feature, layer) => {
      const id = `rencana-${feature.properties?.id ?? '1'}`;
      const [lng, lat] = feature.geometry.coordinates;
      const distKm = haversineKm(lat, lng, TPA_LAT, TPA_LNG);
      const zone = classifyBufferZone(distKm);
      tpsLayerMap.set(id, layer);

      layer.bindPopup(`
        <div class="popup-card">
          <div class="popup-kicker">Perencanaan</div>
          <div class="popup-title">Rencana TPS ${escapeHtml(feature.properties?.id ?? '')}</div>
          <table class="popup-table">
            <tr><th>Keterangan</th><td>${escapeHtml(feature.properties?.Keterangan || 'Rencana TPS')}</td></tr>
            <tr><th>Jarak ke TPA</th><td class="mono">${formatKm(distKm)}</td></tr>
            <tr><th>Zona Buffer</th><td class="${zone.cls}">${escapeHtml(zone.label)}</td></tr>
            <tr><th>Koordinat</th><td class="mono">${lat.toFixed(4)}, ${lng.toFixed(4)}</td></tr>
          </table>
        </div>
      `);
    }
  }).addTo(map);

  // 8. TPS Eksisting
  const layerTPSEksisting = new L.geoJson(window.json_TPSEksisting_8, {
    pane: 'pane_TPSEksisting_8',
    pointToLayer: (_feature, latlng) => L.marker(latlng, {
      pane: 'pane_TPSEksisting_8',
      icon: createPointIcon(ICON_TPS_URL, 'TPS Eksisting', 'tps-eksisting', 30),
      opacity: layerOpacity.tpsEksisting
    }),
    onEachFeature: (feature, layer) => {
      const id = `eksisting-${feature.properties?.id ?? ''}`;
      const [lng, lat] = feature.geometry.coordinates;
      const distKm = haversineKm(lat, lng, TPA_LAT, TPA_LNG);
      const zone = classifyBufferZone(distKm);
      tpsLayerMap.set(id, layer);

      layer.bindPopup(`
        <div class="popup-card">
          <div class="popup-kicker">TPS Eksisting</div>
          <div class="popup-title">TPS #${escapeHtml(feature.properties?.id ?? '-')}</div>
          <table class="popup-table">
            <tr><th>Status</th><td>Aktif / Eksisting</td></tr>
            <tr><th>Jarak ke TPA</th><td class="mono">${formatKm(distKm)}</td></tr>
            <tr><th>Zona Buffer</th><td class="${zone.cls}">${escapeHtml(zone.label)}</td></tr>
            <tr><th>Koordinat</th><td class="mono">${lat.toFixed(4)}, ${lng.toFixed(4)}</td></tr>
          </table>
        </div>
      `);
    }
  }).addTo(map);

  // Build Layer Control List inside Sidebar Tab 1
  const layerMeta = [
    {
      key: 'tpa',
      name: 'TPA Mojokerto',
      iconUrl: ICON_TPA_URL,
      iconVariant: 'tpa',
      swatch: '#0f766e',
      shape: 'circle',
      layer: layerTPA,
      applyOpacity: (val) => setGroupMarkerOpacity(layerTPA, val)
    },
    {
      key: 'rencanaTps',
      name: 'Rencana TPS',
      iconUrl: ICON_TPS_URL,
      iconVariant: 'tps-rencana',
      swatch: '#2563eb',
      shape: 'circle',
      layer: layerRencanaTPS,
      applyOpacity: (val) => setGroupMarkerOpacity(layerRencanaTPS, val)
    },
    {
      key: 'tpsEksisting',
      name: 'TPS Eksisting (8 titik)',
      iconUrl: ICON_TPS_URL,
      iconVariant: 'tps-eksisting',
      swatch: '#dc2626',
      shape: 'circle',
      layer: layerTPSEksisting,
      applyOpacity: (val) => setGroupMarkerOpacity(layerTPSEksisting, val)
    },
    {
      key: 'kecamatan',
      name: 'Administrasi Kecamatan',
      swatch: '#0f766e',
      shape: 'square',
      layer: layerKecamatan,
      applyOpacity: () => layerKecamatan.setStyle(getKecStyle)
    },
    {
      key: 'kota',
      name: 'Kota Mojokerto',
      swatch: '#64748b',
      shape: 'square',
      layer: layerKota,
      applyOpacity: () => layerKota.setStyle(getKotaStyle)
    },
    {
      key: 'buffer',
      name: 'Buffer TPA (5 / 10 / 15 km)',
      swatch: '#e79970',
      shape: 'square',
      layer: layerBuffer,
      applyOpacity: () => layerBuffer.setStyle(getBufferStyle)
    },
    {
      key: 'wo',
      name: 'Weighted Overlay (WO)',
      swatch: '#1a9641',
      shape: 'square',
      layer: layerWO,
      applyOpacity: (val) => layerWO.setOpacity(val)
    },
    {
      key: 'lereng',
      name: 'Kemiringan Lereng',
      swatch: '#8bc9a0',
      shape: 'square',
      layer: layerLereng,
      applyOpacity: (val) => layerLereng.setOpacity(val)
    }
  ];

  const layerControlList = document.getElementById('layerControlList');
  if (layerControlList) {
    layerControlList.innerHTML = layerMeta.map((item) => {
      const pct = Math.round(layerOpacity[item.key] * 100);
      return `
        <div class="layer-item" data-layer-key="${item.key}">
          <div class="layer-top">
            <label class="layer-toggle">
              <input type="checkbox" checked data-toggle-key="${item.key}" />
              ${item.iconUrl
                ? `<span class="layer-icon-badge ${item.iconVariant}"><img src="${item.iconUrl}" alt="${escapeHtml(item.name)}" referrerpolicy="no-referrer" /></span>`
                : `<span class="layer-swatch ${item.shape}" style="background:${item.swatch};"></span>`}
              <span class="layer-name">${escapeHtml(item.name)}</span>
            </label>
            <span class="layer-opacity-val" data-val-key="${item.key}">${pct}%</span>
          </div>
          <div class="layer-slider-row">
            <input
              type="range"
              min="0"
              max="100"
              value="${pct}"
              class="opacity-slider"
              aria-label="Transparansi ${escapeHtml(item.name)}"
              data-slider-key="${item.key}"
            />
          </div>
        </div>
      `;
    }).join('');

    layerControlList.addEventListener('change', (e) => {
      const key = e.target.getAttribute('data-toggle-key');
      if (!key) return;
      const meta = layerMeta.find((m) => m.key === key);
      if (!meta) return;
      const row = e.target.closest('.layer-item');
      if (e.target.checked) {
        map.addLayer(meta.layer);
        row?.classList.remove('is-hidden');
      } else {
        map.removeLayer(meta.layer);
        row?.classList.add('is-hidden');
      }
    });

    layerControlList.addEventListener('input', (e) => {
      const key = e.target.getAttribute('data-slider-key');
      if (!key) return;
      const meta = layerMeta.find((m) => m.key === key);
      if (!meta) return;
      const pct = Number(e.target.value);
      layerOpacity[key] = pct / 100;
      const valEl = layerControlList.querySelector(`[data-val-key="${key}"]`);
      if (valEl) valEl.textContent = `${pct}%`;
      meta.applyOpacity(layerOpacity[key]);
    });
  }

  // Basemap Switcher
  const basemapControl = document.getElementById('basemapControl');
  if (basemapControl) {
    basemapControl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-basemap]');
      if (!btn) return;
      const nextKey = btn.getAttribute('data-basemap');
      if (!nextKey || nextKey === activeBasemapKey || !basemaps[nextKey]) return;
      map.removeLayer(basemaps[activeBasemapKey]);
      basemaps[nextKey].addTo(map);
      activeBasemapKey = nextKey;
      basemapControl.querySelectorAll('.seg-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
    });
  }

  // Tab 2: Kecamatan Statistics Dashboard
  const kecRows = mojokertoKecFeatures.map((f) => ({
    nama: String(f.properties.Kecamatan || ''),
    kepadatan: Number(f.properties.Kepadatan) || 0,
    luas: Number(f.properties.Luas) || 0
  }));

  const totalLuas = kecRows.reduce((s, r) => s + r.luas, 0);
  const avgKep = kecRows.length
    ? kecRows.reduce((s, r) => s + r.kepadatan, 0) / kecRows.length
    : 0;
  const densest = [...kecRows].sort((a, b) => b.kepadatan - a.kepadatan)[0];
  const largest = [...kecRows].sort((a, b) => b.luas - a.luas)[0];

  const kpiGrid = document.getElementById('kpiGrid');
  if (kpiGrid) {
    kpiGrid.innerHTML = `
      <div class="kpi-cell">
        <div class="kpi-label">Kecamatan</div>
        <div class="kpi-value">${kecRows.length}</div>
        <div class="kpi-sub">Kab. Mojokerto</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">Total Luas</div>
        <div class="kpi-value">${formatNumber(totalLuas)} ha</div>
        <div class="kpi-sub">${(totalLuas / 100).toFixed(1).replace('.', ',')} km²</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">Rata-rata Kepadatan</div>
        <div class="kpi-value">${formatNumber(avgKep)}</div>
        <div class="kpi-sub">jiwa/km²</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">Terpadat</div>
        <div class="kpi-value">${densest ? formatNumber(densest.kepadatan) : '-'}</div>
        <div class="kpi-sub">${densest ? escapeHtml(densest.nama) : '-'}</div>
      </div>
    `;
  }

  const kpiHighlights = document.getElementById('kpiHighlights');
  if (kpiHighlights && largest) {
    kpiHighlights.innerHTML = `
      <span>Terluas: <strong>${escapeHtml(largest.nama)}</strong> (${formatNumber(largest.luas)} ha)</span>
    `;
  }

  let kecSortKey = 'kepadatan';
  let kecSearchQuery = '';
  const kecTableBody = document.getElementById('kecTableBody');
  const kecEmptyState = document.getElementById('kecEmptyState');

  function renderKecTable() {
    if (!kecTableBody || !kecEmptyState) return;
    const q = kecSearchQuery.trim().toLowerCase();
    const filtered = kecRows.filter((r) => r.nama.toLowerCase().includes(q));
    filtered.sort((a, b) => {
      if (kecSortKey === 'nama') return a.nama.localeCompare(b.nama, 'id');
      if (kecSortKey === 'luas') return b.luas - a.luas;
      return b.kepadatan - a.kepadatan;
    });

    if (filtered.length === 0) {
      kecTableBody.innerHTML = '';
      kecEmptyState.hidden = false;
      return;
    }

    kecEmptyState.hidden = true;
    kecTableBody.innerHTML = filtered.map((r) => `
      <tr data-kec="${escapeHtml(r.nama)}" class="${selectedKecName === r.nama ? 'selected' : ''}">
        <td class="row-primary">${escapeHtml(r.nama)}</td>
        <td class="num">${formatNumber(r.kepadatan)}</td>
        <td class="num">${formatNumber(r.luas)}</td>
      </tr>
    `).join('');
  }

  renderKecTable();

  const kecSearchInput = document.getElementById('kecSearchInput');
  if (kecSearchInput) {
    kecSearchInput.addEventListener('input', (e) => {
      kecSearchQuery = e.target.value;
      renderKecTable();
    });
  }

  const btnResetKecSearch = document.getElementById('btnResetKecSearch');
  if (btnResetKecSearch) {
    btnResetKecSearch.addEventListener('click', () => {
      kecSearchQuery = '';
      if (kecSearchInput) kecSearchInput.value = '';
      renderKecTable();
    });
  }

  const kecSortControl = document.getElementById('kecSortControl');
  if (kecSortControl) {
    kecSortControl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-sort]');
      if (!btn) return;
      kecSortKey = btn.getAttribute('data-sort');
      kecSortControl.querySelectorAll('.seg-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      renderKecTable();
    });
  }

  if (kecTableBody) {
    kecTableBody.addEventListener('click', (e) => {
      const row = e.target.closest('tr[data-kec]');
      if (!row) return;
      const name = row.getAttribute('data-kec');
      const targetLayer = kecLayerMap.get(name);
      if (!targetLayer) return;

      selectedKecName = name;
      activeKecLayer = targetLayer;
      if (!map.hasLayer(layerKecamatan)) {
        map.addLayer(layerKecamatan);
        const cb = document.querySelector('[data-toggle-key="kecamatan"]');
        if (cb) cb.checked = true;
        document.querySelector('[data-layer-key="kecamatan"]')?.classList.remove('is-hidden');
      }
      layerKecamatan.setStyle(getKecStyle);
      renderKecTable();

      map.fitBounds(targetLayer.getBounds(), { padding: [48, 48], maxZoom: 13 });
      targetLayer.openPopup(targetLayer.getBounds().getCenter());
      if (window.innerWidth <= 900) setSidebarOpen(false);
    });
  }

  // Choropleth toggle
  const toggleChoropleth = document.getElementById('toggleChoropleth');
  const choroplethLegend = document.getElementById('choroplethLegend');
  if (toggleChoropleth) {
    toggleChoropleth.addEventListener('change', (e) => {
      choroplethEnabled = e.target.checked;
      if (choroplethLegend) choroplethLegend.hidden = !choroplethEnabled;
      if (choroplethEnabled && layerOpacity.kecamatan < 0.6) {
        layerOpacity.kecamatan = 0.65;
        const slider = document.querySelector('[data-slider-key="kecamatan"]');
        const valEl = document.querySelector('[data-val-key="kecamatan"]');
        if (slider) slider.value = '65';
        if (valEl) valEl.textContent = '65%';
      } else if (!choroplethEnabled && layerOpacity.kecamatan > 0.5) {
        layerOpacity.kecamatan = 0.14;
        const slider = document.querySelector('[data-slider-key="kecamatan"]');
        const valEl = document.querySelector('[data-val-key="kecamatan"]');
        if (slider) slider.value = '14';
        if (valEl) valEl.textContent = '14%';
      }
      if (choroplethEnabled && !map.hasLayer(layerKecamatan)) {
        map.addLayer(layerKecamatan);
        const cb = document.querySelector('[data-toggle-key="kecamatan"]');
        if (cb) cb.checked = true;
        document.querySelector('[data-layer-key="kecamatan"]')?.classList.remove('is-hidden');
      }
      layerKecamatan.setStyle(getKecStyle);
    });
  }

  // Tab 3: Distance Analysis (TPS to TPA)
  const tpaSpotlightCard = document.getElementById('tpaSpotlightCard');
  if (tpaSpotlightCard) {
    tpaSpotlightCard.innerHTML = `
      <div class="tpa-photo-wrap" id="tpaPhotoWrap">
        <img
          src="images/tpa-mojokerto.jpg"
          alt="Foto lokasi TPA Mojokerto"
          class="tpa-photo"
          id="tpaSpotlightImg"
          referrerpolicy="no-referrer"
        />
      </div>
      <div class="tpa-card-body">
        <h3 class="tpa-card-title">TPA Mojokerto</h3>
        <div class="tpa-coords">Lat ${TPA_LAT.toFixed(6)} · Lon ${TPA_LNG.toFixed(6)}</div>
        <button type="button" id="btnFocusTPA" class="btn btn-primary btn-sm" style="width: 100%;">
          <i class="fas fa-location-arrow" aria-hidden="true"></i>
          Fokus ke TPA Mojokerto
        </button>
      </div>
    `;

    const img = document.getElementById('tpaSpotlightImg');
    if (img) {
      img.addEventListener('error', () => {
        if (!img.dataset.triedFallback) {
          img.dataset.triedFallback = '1';
          img.src = 'gambartpa';
          return;
        }
        const wrap = document.getElementById('tpaPhotoWrap');
        if (wrap) {
          wrap.innerHTML = '<div class="tpa-photo-fallback"><i class="fas fa-image" aria-hidden="true"></i><span>Foto TPA tidak tersedia</span></div>';
        }
      });
    }

    const btnFocusTPA = document.getElementById('btnFocusTPA');
    if (btnFocusTPA) {
      btnFocusTPA.addEventListener('click', () => {
        map.setView([TPA_LAT, TPA_LNG], 15);
        layerTPA.eachLayer((l) => l.openPopup());
        if (window.innerWidth <= 900) setSidebarOpen(false);
      });
    }
  }

  // Gather all TPS records
  const tpsRecords = [];
  for (const f of (window.json_TPSEksisting_8?.features || [])) {
    const [lng, lat] = f.geometry.coordinates;
    const distanceKm = haversineKm(lat, lng, TPA_LAT, TPA_LNG);
    tpsRecords.push({
      id: `eksisting-${f.properties?.id}`,
      name: `TPS #${f.properties?.id}`,
      type: 'eksisting',
      typeLabel: 'Eksisting',
      lat,
      lng,
      distanceKm,
      zone: classifyBufferZone(distanceKm)
    });
  }
  for (const f of (window.json_TPS_7?.features || [])) {
    const [lng, lat] = f.geometry.coordinates;
    const distanceKm = haversineKm(lat, lng, TPA_LAT, TPA_LNG);
    tpsRecords.push({
      id: `rencana-${f.properties?.id}`,
      name: `Rencana TPS ${f.properties?.id}`,
      type: 'rencana',
      typeLabel: 'Rencana',
      lat,
      lng,
      distanceKm,
      zone: classifyBufferZone(distanceKm)
    });
  }
  tpsRecords.sort((a, b) => a.distanceKm - b.distanceKm);

  const distanceKpiGrid = document.getElementById('distanceKpiGrid');
  if (distanceKpiGrid && tpsRecords.length > 0) {
    const eksCount = tpsRecords.filter((r) => r.type === 'eksisting').length;
    const renCount = tpsRecords.filter((r) => r.type === 'rencana').length;
    const closest = tpsRecords[0];
    const farthest = tpsRecords[tpsRecords.length - 1];
    distanceKpiGrid.innerHTML = `
      <div class="kpi-cell">
        <div class="kpi-label">TPS Eksisting</div>
        <div class="kpi-value">${eksCount}</div>
        <div class="kpi-sub">titik aktif</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">Rencana TPS</div>
        <div class="kpi-value">${renCount}</div>
        <div class="kpi-sub">titik rencana</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">Jarak Terdekat</div>
        <div class="kpi-value">${formatKm(closest.distanceKm)}</div>
        <div class="kpi-sub">${escapeHtml(closest.name)}</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">Jarak Terjauh</div>
        <div class="kpi-value">${formatKm(farthest.distanceKm)}</div>
        <div class="kpi-sub">${escapeHtml(farthest.name)}</div>
      </div>
    `;
  }

  let tpsFilter = 'all';
  const tpsTableBody = document.getElementById('tpsTableBody');
  const btnClearDistance = document.getElementById('btnClearDistance');

  function renderTpsTable() {
    if (!tpsTableBody) return;
    const list = tpsFilter === 'all' ? tpsRecords : tpsRecords.filter((r) => r.type === tpsFilter);
    tpsTableBody.innerHTML = list.map((r) => `
      <tr data-tps-id="${escapeHtml(r.id)}" class="${selectedTpsId === r.id ? 'selected' : ''}">
        <td>
          <div class="row-primary">${escapeHtml(r.name)}</div>
          <div class="row-meta">${escapeHtml(r.typeLabel)}</div>
        </td>
        <td class="num">${formatKm(r.distanceKm)}</td>
        <td class="${r.zone.cls}">${escapeHtml(r.zone.label)}</td>
      </tr>
    `).join('');
  }

  renderTpsTable();

  const tpsFilterControl = document.getElementById('tpsFilterControl');
  if (tpsFilterControl) {
    tpsFilterControl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-filter]');
      if (!btn) return;
      tpsFilter = btn.getAttribute('data-filter');
      tpsFilterControl.querySelectorAll('.seg-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      renderTpsTable();
    });
  }

  function clearDistanceLine() {
    distanceLineGroup.clearLayers();
    selectedTpsId = null;
    if (btnClearDistance) btnClearDistance.hidden = true;
    renderTpsTable();
  }

  if (btnClearDistance) {
    btnClearDistance.addEventListener('click', clearDistanceLine);
  }

  if (tpsTableBody) {
    tpsTableBody.addEventListener('click', (e) => {
      const row = e.target.closest('tr[data-tps-id]');
      if (!row) return;
      const id = row.getAttribute('data-tps-id');
      const rec = tpsRecords.find((r) => r.id === id);
      if (!rec) return;

      selectedTpsId = id;
      renderTpsTable();

      distanceLineGroup.clearLayers();
      const line = L.polyline(
        [[rec.lat, rec.lng], [TPA_LAT, TPA_LNG]],
        {
          pane: 'pane_DistanceLine',
          color: '#0f766e',
          weight: 2.5,
          dashArray: '6 5',
          opacity: 0.95
        }
      ).addTo(distanceLineGroup);

      const midLat = (rec.lat + TPA_LAT) / 2;
      const midLng = (rec.lng + TPA_LNG) / 2;
      L.tooltip({
        permanent: true,
        direction: 'center',
        className: 'distance-tooltip',
        pane: 'tooltipPane'
      })
        .setLatLng([midLat, midLng])
        .setContent(`${rec.name} → TPA: ${formatKm(rec.distanceKm)}`)
        .addTo(distanceLineGroup);

      if (btnClearDistance) btnClearDistance.hidden = false;

      const tpsLayer = tpsLayerMap.get(id);
      map.fitBounds(line.getBounds(), { padding: [70, 70], maxZoom: 14 });
      if (tpsLayer) {
        tpsLayer.openPopup();
      }
      if (window.innerWidth <= 900) setSidebarOpen(false);
    });
  }

  // Unified Local SHP/GeoJSON + OpenStreetMap Search Control
  function ensureLayerVisible(key, leafletLayer) {
    if (!map.hasLayer(leafletLayer)) {
      map.addLayer(leafletLayer);
      const cb = document.querySelector(`[data-toggle-key="${key}"]`);
      if (cb) cb.checked = true;
      document.querySelector(`[data-layer-key="${key}"]`)?.classList.remove('is-hidden');
    }
  }

  function showTpsConnection(rec) {
    selectedTpsId = rec.id;
    renderTpsTable();
    distanceLineGroup.clearLayers();
    const line = L.polyline(
      [[rec.lat, rec.lng], [TPA_LAT, TPA_LNG]],
      {
        pane: 'pane_DistanceLine',
        color: '#0f766e',
        weight: 2.5,
        dashArray: '6 5',
        opacity: 0.95
      }
    ).addTo(distanceLineGroup);

    L.tooltip({
      permanent: true,
      direction: 'center',
      className: 'distance-tooltip',
      pane: 'tooltipPane'
    })
      .setLatLng([(rec.lat + TPA_LAT) / 2, (rec.lng + TPA_LNG) / 2])
      .setContent(`${rec.name} → TPA: ${formatKm(rec.distanceKm)}`)
      .addTo(distanceLineGroup);

    if (btnClearDistance) btnClearDistance.hidden = false;
    map.fitBounds(line.getBounds(), { padding: [70, 70], maxZoom: 14 });
    const tpsLayer = tpsLayerMap.get(rec.id);
    if (tpsLayer) tpsLayer.openPopup();
  }

  // Build search index across all local SHP/GeoJSON layers
  const shpSearchIndex = [];

  layerTPA.eachLayer((layer) => {
    shpSearchIndex.push({
      title: 'TPA Mojokerto',
      meta: `Titik Acuan TPA · Lat ${TPA_LAT.toFixed(4)}, Lon ${TPA_LNG.toFixed(4)}`,
      layerName: 'TPA Mojokerto',
      iconUrl: ICON_TPA_URL,
      iconVariant: 'tpa',
      swatch: '#0f766e',
      shape: 'circle',
      priority: 1,
      keywords: `tpa mojokerto tempat pemrosesan akhir eksisting ${TPA_LAT.toFixed(4)} ${TPA_LNG.toFixed(4)}`,
      select: () => {
        ensureLayerVisible('tpa', layerTPA);
        map.setView([TPA_LAT, TPA_LNG], 15);
        layer.openPopup();
      }
    });
  });

  for (const rec of tpsRecords) {
    const layerKey = rec.type === 'rencana' ? 'rencanaTps' : 'tpsEksisting';
    const leafletGroup = rec.type === 'rencana' ? layerRencanaTPS : layerTPSEksisting;
    const isRen = rec.type === 'rencana';
    shpSearchIndex.push({
      title: rec.name,
      meta: `${isRen ? 'Rencana TPS' : 'TPS Eksisting'} · ${formatKm(rec.distanceKm)} · ${rec.zone.label}`,
      layerName: isRen ? 'Rencana TPS' : 'TPS Eksisting',
      iconUrl: ICON_TPS_URL,
      iconVariant: isRen ? 'tps-rencana' : 'tps-eksisting',
      swatch: isRen ? '#2563eb' : '#dc2626',
      shape: 'circle',
      priority: 2,
      keywords: `${rec.name} ${rec.typeLabel} ${rec.type === 'rencana' ? 'rencana tps' : 'tps eksisting'} ${rec.id.replace('-', ' ')} ${rec.zone.label}`,
      select: () => {
        ensureLayerVisible(layerKey, leafletGroup);
        showTpsConnection(rec);
      }
    });
  }

  layerKecamatan.eachLayer((layer) => {
    const p = layer.feature?.properties || {};
    const kec = p.Kecamatan || '';
    const desa = p.NAMOBJ || '';
    const kab = p.WADMKK || '';
    const hasKep = p.Kepadatan !== null && p.Kepadatan !== undefined;
    const title = kec || desa || 'Kecamatan';
    const parts = [hasKep ? 'Administrasi Kecamatan' : 'Wilayah Perbatasan'];
    if (desa && desa.toLowerCase() !== kec.toLowerCase()) parts.push(`Desa/Kel. ${desa}`);
    if (kab) parts.push(kab);
    if (hasKep) parts.push(`${formatNumber(Number(p.Kepadatan))} jiwa/km²`);

    shpSearchIndex.push({
      title,
      meta: parts.join(' · '),
      layerName: 'Administrasi Kecamatan',
      swatch: hasKep ? '#0f766e' : '#94a3b8',
      shape: 'square',
      priority: hasKep ? 2 : 4,
      keywords: `${kec} ${desa} ${kab} kecamatan administrasi ${hasKep ? 'mojokerto' : ''}`,
      select: () => {
        ensureLayerVisible('kecamatan', layerKecamatan);
        if (hasKep) {
          selectedKecName = kec;
          activeKecLayer = layer;
          layerKecamatan.setStyle(getKecStyle);
          renderKecTable();
        }
        map.fitBounds(layer.getBounds(), { padding: [48, 48], maxZoom: 13 });
        layer.openPopup(layer.getBounds().getCenter());
      }
    });
  });

  layerKota.eachLayer((layer) => {
    const p = layer.feature?.properties || {};
    const kec = p.WADMKC || '';
    const kel = p.NAMOBJ || '';
    shpSearchIndex.push({
      title: kec ? `${kec}${kel ? ` (${kel})` : ''}` : kel || 'Kota Mojokerto',
      meta: `Kota Mojokerto${kel ? ` · Kel. ${kel}` : ''}`,
      layerName: 'Kota Mojokerto',
      swatch: '#64748b',
      shape: 'square',
      priority: 3,
      keywords: `${kec} ${kel} kota mojokerto kotamadya kelurahan`,
      select: () => {
        ensureLayerVisible('kota', layerKota);
        map.fitBounds(layer.getBounds(), { padding: [48, 48], maxZoom: 14 });
        layer.openPopup(layer.getBounds().getCenter());
      }
    });
  });

  layerBuffer.eachLayer((layer) => {
    const p = layer.feature?.properties || {};
    const id = String(p.OBJECTID ?? '');
    const dist = Number(p.distance);
    const info = BUFFER_COLORS[id];
    const zoneLabel = info?.zone || `Buffer ${formatNumber(dist)} m`;
    shpSearchIndex.push({
      title: `Buffer TPA ${formatNumber(dist)} m`,
      meta: `${zoneLabel} · Radius dari TPA Mojokerto`,
      layerName: 'Buffer TPA',
      swatch: info?.fill || '#e79970',
      shape: 'square',
      priority: 5,
      keywords: `buffer tpa ${dist} ${formatNumber(dist)} ${dist / 1000}km zona ${id} ${zoneLabel}`,
      select: () => {
        ensureLayerVisible('buffer', layerBuffer);
        map.fitBounds(layer.getBounds(), { padding: [36, 36] });
        layer.openPopup(layer.getBounds().getCenter());
      }
    });
  });

  let osmSearchMarker = null;

  const MapSearchControl = L.Control.extend({
    options: { position: 'topleft' },
    onAdd() {
      const container = L.DomUtil.create('div', 'map-search-control leaflet-control');
      container.innerHTML = `
        <div class="map-search-bar">
          <button type="button" class="map-search-btn" title="Cari layer SHP atau alamat" aria-label="Cari layer SHP atau alamat">
            <i class="fas fa-search" aria-hidden="true"></i>
          </button>
          <div class="map-search-input-wrap">
            <input
              type="text"
              class="map-search-input"
              placeholder="Cari kecamatan, TPA, TPS, buffer..."
              aria-label="Cari fitur peta SHP atau alamat"
              autocomplete="off"
            />
            <button type="button" class="map-search-clear" title="Hapus pencarian" aria-label="Hapus pencarian">
              <i class="fas fa-times" aria-hidden="true"></i>
            </button>
          </div>
        </div>
        <div class="map-search-dropdown" role="listbox" aria-label="Hasil pencarian"></div>
      `;

      L.DomEvent.disableClickPropagation(container);
      L.DomEvent.disableScrollPropagation(container);

      const toggleBtn = container.querySelector('.map-search-btn');
      const inputEl = container.querySelector('.map-search-input');
      const clearBtn = container.querySelector('.map-search-clear');
      const dropdown = container.querySelector('.map-search-dropdown');

      let currentItems = [];
      let activeIdx = -1;
      let osmLoading = false;
      let osmResults = null;
      let osmError = '';

      function searchLocal(query) {
        const q = query.trim().toLowerCase();
        if (!q) return [];
        const tokens = q.split(/\s+/);
        return shpSearchIndex
          .map((item) => {
            const hay = `${item.title} ${item.keywords}`.toLowerCase();
            if (!tokens.every((t) => hay.includes(t))) return null;
            const titleLow = item.title.toLowerCase();
            const score = titleLow.startsWith(q) ? 0 : titleLow.includes(q) ? 1 : 2;
            return { item, score: score * 10 + item.priority };
          })
          .filter(Boolean)
          .sort((a, b) => a.score - b.score || a.item.title.localeCompare(b.item.title, 'id'))
          .slice(0, 10)
          .map((x) => x.item);
      }

      async function fetchOsm(query) {
        osmLoading = true;
        osmError = '';
        osmResults = null;
        renderDropdown(query);
        try {
          const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&countrycodes=id&q=${encodeURIComponent(query)}`;
          const res = await fetch(url, { headers: { Accept: 'application/json' } });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const data = await res.json();
          osmResults = Array.isArray(data) ? data : [];
        } catch {
          osmError = 'Gagal mencari alamat di OpenStreetMap.';
          osmResults = [];
        } finally {
          osmLoading = false;
          renderDropdown(inputEl.value);
        }
      }

      function renderDropdown(query) {
        const trimmed = query.trim();
        currentItems = [];
        activeIdx = -1;

        if (!trimmed) {
          dropdown.innerHTML = `
            <div class="map-search-hint">
              Ketik nama fitur dari data SHP peta. Contoh: <strong>Sooko</strong>, <strong>TPA</strong>, <strong>TPS 4</strong>, <strong>Pulorejo</strong>, atau <strong>5000</strong>.
            </div>
          `;
          dropdown.classList.add('is-open');
          return;
        }

        const localMatches = searchLocal(trimmed);
        let html = '';

        if (localMatches.length > 0) {
          html += `<div class="map-search-section-label">Data Peta Lokal (SHP) · ${localMatches.length} hasil</div>`;
          localMatches.forEach((item) => {
            const idx = currentItems.length;
            currentItems.push({ kind: 'local', item });
            html += `
              <button type="button" class="map-search-item" role="option" data-result-idx="${idx}">
                ${item.iconUrl
                  ? `<span class="map-search-icon-badge ${item.iconVariant}"><img src="${item.iconUrl}" alt="${escapeHtml(item.title)}" referrerpolicy="no-referrer" /></span>`
                  : `<span class="map-search-swatch ${item.shape}" style="background:${item.swatch};"></span>`}
                <span class="map-search-text">
                  <div class="map-search-title">${escapeHtml(item.title)}</div>
                  <div class="map-search-meta">${escapeHtml(item.meta)}</div>
                </span>
              </button>
            `;
          });
        } else {
          html += `<div class="map-search-hint">Tidak ada fitur SHP yang cocok dengan "${escapeHtml(trimmed)}".</div>`;
        }

        if (osmLoading) {
          html += `<div class="map-search-hint">Mencari alamat di OpenStreetMap...</div>`;
        } else if (osmResults !== null) {
          if (osmError) {
            html += `<div class="map-search-hint">${escapeHtml(osmError)}</div>`;
          } else if (osmResults.length > 0) {
            html += `<div class="map-search-section-label">Alamat OpenStreetMap · ${osmResults.length} hasil</div>`;
            osmResults.forEach((place) => {
              const idx = currentItems.length;
              currentItems.push({ kind: 'osm', place });
              const mainName = String(place.display_name || '').split(',')[0] || 'Lokasi';
              html += `
                <button type="button" class="map-search-item" role="option" data-result-idx="${idx}">
                  <span class="map-search-swatch circle" style="background:#334155;"></span>
                  <span class="map-search-text">
                    <div class="map-search-title">${escapeHtml(mainName)}</div>
                    <div class="map-search-meta">${escapeHtml(place.display_name || '')}</div>
                  </span>
                </button>
              `;
            });
          } else {
            html += `<div class="map-search-hint">Alamat tidak ditemukan di OpenStreetMap.</div>`;
          }
        } else if (trimmed.length >= 3) {
          const idx = currentItems.length;
          currentItems.push({ kind: 'fetch-osm', query: trimmed });
          html += `
            <button type="button" class="map-search-action" data-result-idx="${idx}">
              <i class="fas fa-globe" aria-hidden="true"></i>
              <span>Cari alamat "${escapeHtml(trimmed)}" di OpenStreetMap</span>
            </button>
          `;
        }

        dropdown.innerHTML = html;
        dropdown.classList.add('is-open');
      }

      function executeChoice(choice) {
        if (!choice) return;
        if (choice.kind === 'fetch-osm') {
          fetchOsm(choice.query);
          return;
        }
        if (choice.kind === 'local') {
          if (osmSearchMarker) {
            map.removeLayer(osmSearchMarker);
            osmSearchMarker = null;
          }
          choice.item.select();
          inputEl.value = choice.item.title;
          clearBtn.classList.add('visible');
          dropdown.classList.remove('is-open');
          if (window.innerWidth <= 900) setSidebarOpen(false);
          return;
        }
        if (choice.kind === 'osm') {
          const lat = Number(choice.place.lat);
          const lon = Number(choice.place.lon);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
          if (osmSearchMarker) {
            map.removeLayer(osmSearchMarker);
          }
          const name = String(choice.place.display_name || 'Hasil Alamat');
          osmSearchMarker = L.marker([lat, lon])
            .bindPopup(`<div class="popup-card"><div class="popup-kicker">Alamat OpenStreetMap</div><div class="popup-title">${escapeHtml(name.split(',')[0])}</div><div style="font-size:11px;color:#475569;">${escapeHtml(name)}</div></div>`)
            .addTo(map)
            .openPopup();
          map.setView([lat, lon], 16);
          inputEl.value = name.split(',')[0];
          clearBtn.classList.add('visible');
          dropdown.classList.remove('is-open');
          if (window.innerWidth <= 900) setSidebarOpen(false);
        }
      }

      function updateActiveHighlight() {
        dropdown.querySelectorAll('[data-result-idx]').forEach((el) => {
          el.classList.toggle('active', Number(el.getAttribute('data-result-idx')) === activeIdx);
        });
        const activeEl = dropdown.querySelector(`[data-result-idx="${activeIdx}"]`);
        activeEl?.scrollIntoView({ block: 'nearest' });
      }

      toggleBtn.addEventListener('click', () => {
        const isOpen = container.classList.toggle('is-open');
        if (isOpen) {
          inputEl.focus();
          renderDropdown(inputEl.value);
        } else {
          dropdown.classList.remove('is-open');
        }
      });

      inputEl.addEventListener('focus', () => {
        renderDropdown(inputEl.value);
      });

      inputEl.addEventListener('input', () => {
        osmResults = null;
        osmError = '';
        clearBtn.classList.toggle('visible', inputEl.value.length > 0);
        renderDropdown(inputEl.value);
      });

      clearBtn.addEventListener('click', () => {
        inputEl.value = '';
        osmResults = null;
        osmError = '';
        clearBtn.classList.remove('visible');
        if (osmSearchMarker) {
          map.removeLayer(osmSearchMarker);
          osmSearchMarker = null;
        }
        inputEl.focus();
        renderDropdown('');
      });

      inputEl.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          dropdown.classList.remove('is-open');
          container.classList.remove('is-open');
          return;
        }
        if (e.key === 'ArrowDown') {
          if (currentItems.length === 0) return;
          e.preventDefault();
          activeIdx = (activeIdx + 1) % currentItems.length;
          updateActiveHighlight();
          return;
        }
        if (e.key === 'ArrowUp') {
          if (currentItems.length === 0) return;
          e.preventDefault();
          activeIdx = activeIdx <= 0 ? currentItems.length - 1 : activeIdx - 1;
          updateActiveHighlight();
          return;
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          const chosen = activeIdx >= 0 ? currentItems[activeIdx] : currentItems[0];
          executeChoice(chosen);
        }
      });

      dropdown.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-result-idx]');
        if (!btn) return;
        const idx = Number(btn.getAttribute('data-result-idx'));
        executeChoice(currentItems[idx]);
      });

      map.on('click', () => {
        dropdown.classList.remove('is-open');
      });

      return container;
    }
  });

  new MapSearchControl().addTo(map);

  // Sidebar Tabs
  const tabBtns = document.querySelectorAll('.tab-btn');
  const tabPanels = document.querySelectorAll('.tab-panel');
  tabBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-tab');
      tabBtns.forEach((b) => {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      tabPanels.forEach((p) => {
        p.classList.toggle('active', p.id === targetId);
      });
    });
  });

  // Sidebar Collapse / Mobile Drawer
  const appShell = document.getElementById('appShell');
  const btnToggleSidebar = document.getElementById('btnToggleSidebar');
  const toggleSidebarLabel = document.getElementById('toggleSidebarLabel');
  const sidebarBackdrop = document.getElementById('sidebarBackdrop');

  function setSidebarOpen(open) {
    appShell.classList.toggle('sidebar-collapsed', !open);
    btnToggleSidebar?.setAttribute('aria-expanded', String(open));
    if (toggleSidebarLabel) {
      toggleSidebarLabel.textContent = open ? 'Sembunyikan Panel' : 'Tampilkan Panel';
    }
    setTimeout(() => map.invalidateSize(), 220);
  }

  // Start collapsed on narrow mobile screens so map is visible immediately
  if (window.innerWidth <= 900) {
    setSidebarOpen(false);
  }

  btnToggleSidebar?.addEventListener('click', () => {
    const isCollapsed = appShell.classList.contains('sidebar-collapsed');
    setSidebarOpen(isCollapsed);
  });

  sidebarBackdrop?.addEventListener('click', () => setSidebarOpen(false));

  // Reset Map View
  const btnResetView = document.getElementById('btnResetView');
  btnResetView?.addEventListener('click', () => {
    map.fitBounds(INITIAL_BOUNDS);
  });

  // Keep Leaflet crisp on resize
  window.addEventListener('resize', () => {
    map.invalidateSize();
  });
})();
