// script.js
document.addEventListener('DOMContentLoaded', () => {
  // ====== DOM ======
  const yearSelect     = document.getElementById('yearSelect');
  const districtSelect = document.getElementById('districtSelect');
  const typeSelect     = document.getElementById('typeSelect');
  const districtStackedBarsCanvas = document.getElementById('districtStackedBars');
  const districtStackedBarsCtx = districtStackedBarsCanvas ? districtStackedBarsCanvas.getContext('2d') : null;
  let districtStackedBarsChart = null;

  // KPI элементы
  const els = {
    total:   document.getElementById('totalSchools'),
    comfort: document.getElementById('comfortSchools'),
    pub:     document.getElementById('publicSchools'),
    priv:    document.getElementById('privateSchools'),
    avgDef:  document.getElementById('avgDeficit'),
    avgSurp: document.getElementById('avgSurplus'),
  };

  // Chart: дефицит по месяцам
  const deficitCanvas = document.getElementById('deficitChart');
  const chartCtx = deficitCanvas ? deficitCanvas.getContext('2d') : null;
  let deficitChart = null;

  // Chart: распределение по районам (горизонтальные бары)
  const districtBarsCanvas = document.getElementById('districtBars');
  const districtBarsCtx = districtBarsCanvas ? districtBarsCanvas.getContext('2d') : null;
  let districtBarsChart = null;

  // ====== DATA ======
  let allSchoolFeatures = [];   // Feature[]
  let districtsFC = null;       // FeatureCollection

  // ====== MAP ======
  const map = new maplibregl.Map({
    container: 'map',
    style: {
      version: 8,
      sources: {
        "osm": {
          type: "raster",
          tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
          tileSize: 256,
          attribution: "© OpenStreetMap contributors"
        }
      },
      layers: [{ id: "osm-layer", type: "raster", source: "osm" }]
    },
    center: [76.885, 43.238],
    zoom: 11
  });
  map.addControl(new maplibregl.NavigationControl(), 'top-right');
  map.on('load', init);

  // ====== INIT ======
  async function init() {
    try {
      // Поменяй пути на свои при необходимости
      const [districts, schools] = await Promise.all([
        fetch('data/almaty_gdf.geojson').then(r => r.ok ? r.json() : null).catch(() => null),
        fetch('data/schools.geojson').then(r => r.json()),
      ]);

      districtsFC = districts || null;
      allSchoolFeatures = (schools && schools.features) ? schools.features : [];

      // Нормализуем типы полей
      allSchoolFeatures.forEach(f => {
        const p = f.properties || {};
        // Числовые поля
        ['deficit','surplus','total_capacity','actual_students','scaled_radius'].forEach(k => {
          if (p[k] !== undefined && p[k] !== null && `${p[k]}` !== '') {
            const n = Number(p[k]);
            p[k] = Number.isFinite(n) ? n : 0;
          } else {
            p[k] = 0;
          }
        });
        // Год строго числом (ВАЖНО для фильтра)
        if (p.year !== undefined && p.year !== null && `${p.year}` !== '') {
          const y = Number(p.year);
          p.year = Number.isFinite(y) ? y : null;
        } else {
          p.year = null;
        }
        // district нормализуем пробелы
        if (p.district !== undefined && p.district !== null) {
          p.district = String(p.district).trim();
        }

        f.properties = p;
      });

      // СЛОИ КАРТЫ
      if (districtsFC) {
        if (!map.getSource('districts')) {
          map.addSource('districts', { type: 'geojson', data: districtsFC });
        }
        if (!map.getLayer('district-fill')) {
          map.addLayer({ id:'district-fill', type:'fill', source:'districts',
            paint:{ 'fill-color':'#7aa2ff','fill-opacity':0.08 }});
        }
        if (!map.getLayer('district-outline')) {
          map.addLayer({ id:'district-outline', type:'line', source:'districts',
            paint:{ 'line-color':'#386CCC','line-width':1.2 }});
        }
      }

      if (!map.getSource('schools')) {
        map.addSource('schools', {
          type:'geojson',
          data:{ type:'FeatureCollection', features: allSchoolFeatures }
        });
      }
      if (!map.getLayer('schools-layer')) {
        map.addLayer({
          id: 'schools-layer',
          type: 'circle',
          source: 'schools',
          paint: {
            'circle-radius': ['coalesce', ['get','scaled_radius'], 6],
            'circle-color': ['coalesce', ['get','circle_color'], '#FF7A59'],
            'circle-stroke-width': 1,
            'circle-stroke-color': '#000',
            'circle-opacity': 0.85
          }
        });
      }

      // попап по клику
      map.on('click','schools-layer', (e) => {
        const f = e.features?.[0];
        if (!f) return;
        const p = f.properties || {};
        new maplibregl.Popup()
          .setLngLat(f.geometry.coordinates)
          .setHTML(`
            <strong>${p.organization_name ?? 'Школа'}</strong><br/>
            Тип: ${safe(p.education_type)}<br/>
            Вместимость: ${fmt(p.total_capacity)}<br/>
            Ученики: ${fmt(p.actual_students)}<br/>
            Дефицит: ${fmt(p.deficit)} | Профицит: ${fmt(p.surplus)}
          `)
          .addTo(map);
      });

      // Фильтры
      initYearFilter();
      initDistrictFilter();
      initTypeFilter();

      // Первый рендер
      applyFiltersAndUpdate();
    } catch (err) {
      console.error('Init error:', err);
    }
  }

  // ====== ФИЛЬТРЫ ======
  function initYearFilter() {
    const years = new Set(
      allSchoolFeatures.map(f => f.properties?.year).filter(v => v !== null && v !== undefined)
    );
    let list = [];
    if (years.size) {
      list = Array.from(years).map(Number).filter(n => Number.isFinite(n)).sort((a,b)=>a-b);
    } else {
      // запасной вариант
      const cur = new Date().getFullYear();
      for (let y=cur-4; y<=cur; y++) list.push(y);
    }
    yearSelect.innerHTML = '';
    yearSelect.append(new Option('Все годы','__all__'));
    list.forEach(y => yearSelect.append(new Option(y, y)));
    yearSelect.value = '__all__';
    yearSelect.addEventListener('change', applyFiltersAndUpdate);
  }

  function initDistrictFilter() {
    const names = new Set();
    if (districtsFC?.features?.length) {
      districtsFC.features.forEach(f => {
        const d = f.properties?.name_ru || f.properties?.district || f.properties?.name || '';
        if (d) names.add(String(d).trim());
      });
    } else {
      allSchoolFeatures.forEach(f => { const d=f.properties?.district; if (d) names.add(String(d).trim()); });
    }
    districtSelect.innerHTML = '';
    districtSelect.append(new Option('Все районы','__all__'));
    Array.from(names).sort().forEach(n => districtSelect.append(new Option(n, n)));
    districtSelect.value = '__all__';
    districtSelect.addEventListener('change', () => { zoomToDistrict(districtSelect.value); applyFiltersAndUpdate(); });
  }

  function initTypeFilter() {
    const types = new Set();
    allSchoolFeatures.forEach(f => {
      const t = f.properties?.education_type;
      if (t && `${t}`.trim() !== '') types.add(`${t}`.trim());
    });
    typeSelect.innerHTML = '';
    typeSelect.append(new Option('Все типы','__all__'));
    Array.from(types).sort().forEach(t => typeSelect.append(new Option(t, t)));
    typeSelect.value = '__all__';
    typeSelect.addEventListener('change', applyFiltersAndUpdate);
  }

  function zoomToDistrict(name) {
    if (!districtsFC || name === '__all__') return;
    const feat = districtsFC.features.find(f => {
      const n = f.properties?.name_ru || f.properties?.district || f.properties?.name;
      return String(n).trim() === String(name).trim();
    });
    if (!feat) return;
    const b = turf.bbox(feat);
    map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 30, duration: 500 });
  }

  // ====== ПРИМЕНЕНИЕ ФИЛЬТРОВ + РЕНДЕР ======
  function getFilteredFeatures() {
    const yearVal = yearSelect.value;
    const distVal = districtSelect.value;
    const typeVal = typeSelect.value;

    return allSchoolFeatures.filter(f => {
      const p = f.properties || {};
      const okYear = (yearVal === '__all__') || (Number(p.year) === Number(yearVal));
      const okDist = (distVal === '__all__') || (String(p.district || '').trim() === String(distVal).trim());
      const okType = (typeVal === '__all__') || (String(p.education_type || '').trim() === String(typeVal).trim());
      return okYear && okDist && okType;
    });
  }

  function applyFiltersAndUpdate() {
    const yearVal = yearSelect.value;
    const distVal = districtSelect.value;
    const typeVal = typeSelect.value;

    // Фильтр слоя карты (безопасно)
    if (map.getLayer('schools-layer')) {
      const filters = ['all'];
      if (yearVal !== '__all__') filters.push(['==', ['to-number', ['get','year']], Number(yearVal)]);
      if (distVal !== '__all__') filters.push(['==', ['get','district'], distVal]);
      if (typeVal !== '__all__') filters.push(['==', ['get','education_type'], typeVal]);
      map.setFilter('schools-layer', filters);
    }

    const features = getFilteredFeatures();

    // KPI
    renderKPIs(computeKPIs(features));

    // Барчарт по районам
    if (districtStackedBarsCtx) renderDistrictStackedBars(features);


    // Линейный чарт (моки/или заменишь на реальную агрегацию)
    if (chartCtx) {
      const mock = mockMonthlyDeficit();
      updateDeficitChart(mock.labels, mock.values);
    }
  }

  // ====== KPI ======
  function computeKPIs(features) {
    const total = features.length;
    const comfort = features.filter(f => (f.properties?.education_type || '').toLowerCase().includes('комфорт')).length;
    const priv = features.filter(f => f.properties?.is_private === true).length;
    const pub  = features.filter(f => f.properties?.is_private === false).length;

    const deficits  = features.map(f => Number(f.properties?.deficit || 0));
    const surpluses = features.map(f => Number(f.properties?.surplus || 0));
    const avgDef = deficits.length ? (sum(deficits)/deficits.length) : 0;
    const avgSur = surpluses.length ? (sum(surpluses)/surpluses.length) : 0;

    return { total, comfort, pub, priv, avgDef, avgSur };
  }
  function renderKPIs(k) {
    els.total.textContent   = k.total;
    els.comfort.textContent = k.comfort;
    els.pub.textContent     = k.pub;
    els.priv.textContent    = k.priv;
    els.avgDef.textContent  = k.avgDef.toFixed(1);
    els.avgSurp.textContent = k.avgSur.toFixed(1);
  }

  // ====== ЛИНЕЙНЫЙ ЧАРТ (дефицит) ======
  function mockMonthlyDeficit() {
    const labels = ['Янв','Фев','Мар','Апр','Май','Июн','Июл','Авг','Сен','Окт','Ноя','Дек'];
    const values = Array.from({length:12}, () => +(Math.random()*100).toFixed(1));
    return { labels, values };
  }
  function updateDeficitChart(labels, values) {
    const cfg = {
      type: 'line',
      data: { labels, datasets: [{ label: 'Дефицит', data: values, borderWidth: 2, tension: .2 }] },
      options: { responsive: true, scales: { y: { beginAtZero: true } } }
    };
    if (deficitChart) {
      deficitChart.data.labels = labels;
      deficitChart.data.datasets[0].data = values;
      deficitChart.update();
    } else {
      deficitChart = new Chart(chartCtx, cfg);
    }
  }

  // ====== АГРЕГ ПО РАЙОНАМ + BAR ======
  function buildDistrictCategoryAgg(features) {
  const byDistrict = new Map();
  for (const f of features) {
    const p = f.properties || {};
    const d = p.district || '—';
    if (!byDistrict.has(d)) {
      byDistrict.set(d, { district: d, public: 0, comfort: 0, private: 0 });
    }
    const row = byDistrict.get(d);
    const et = (p.education_type || '').toLowerCase();
    if (et.includes('комфорт')) {
      row.comfort++;
    } else if (p.is_private === true) {
      row.private++;
    } else {
      row.public++;
    }
  }
  return Array.from(byDistrict.values()).sort((a,b) => b.public+b.comfort+b.private - (a.public+a.comfort+a.private));
}

function renderDistrictStackedBars(features) {
  if (!districtStackedBarsCtx) return;
  const rows = buildDistrictCategoryAgg(features);
  const labels   = rows.map(r => r.district);
  const publicData  = rows.map(r => r.public);
  const comfortData = rows.map(r => r.comfort);
  const privateData = rows.map(r => r.private);

  // вот тут конфиг
  const cfg = {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { label: 'Государственная школа', data: publicData, backgroundColor: '#10B981' },
        { label: 'Комфортная школа',      data: comfortData, backgroundColor: '#FBBF24' },
        { label: 'Частная школа',         data: privateData, backgroundColor: '#EF4444' }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false, // контролируем высоту через CSS
      plugins: { legend: { position: 'top' } },
      scales: {
        x: { stacked: true, ticks: { autoSkip: false } },
        y: { stacked: true, beginAtZero: true, ticks: { precision: 0 } }
      }
    }
  };

    if (districtStackedBarsChart) {
      districtStackedBarsChart.data = cfg.data;
      districtStackedBarsChart.update();
    } else {
      districtStackedBarsChart = new Chart(districtStackedBarsCtx, cfg);
    }
  }

  // ====== HELPERS ======
  function sum(arr) { return arr.reduce((a,b) => a + (Number(b) || 0), 0); }
  function fmt(n)   { const v = Number(n); return Number.isFinite(v) ? v.toLocaleString('ru-RU') : '-'; }
  function safe(v)  { return (v === null || v === undefined) ? '-' : String(v); }
});
