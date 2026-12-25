(() => {
  'use strict';
  const root = document.querySelector('.radar[data-radar-key="brief"]');
  if (!root) return;
  const $ = sel => root.querySelector(sel);
  const siteBase = new URL(root.dataset.siteBase || '/', location.href);
  const dataBase = new URL('data/radar/', siteBase);

  const STEMS = ['甲','乙','丙','丁','戊','己','庚','辛','壬','癸'];
  const BRANCHES = ['子','丑','寅','卯','辰','巳','午','未','申','酉','戌','亥'];
  const ZODIACS = ['鼠','牛','虎','兔','龙','蛇','马','羊','猴','鸡','狗','猪'];
  const LUNAR_DAYS = [
    '','初一','初二','初三','初四','初五','初六','初七','初八','初九','初十',
    '十一','十二','十三','十四','十五','十六','十七','十八','十九','二十',
    '廿一','廿二','廿三','廿四','廿五','廿六','廿七','廿八','廿九','三十'
  ];
  const WEEKDAYS = ['星期日','星期一','星期二','星期三','星期四','星期五','星期六'];
  const XI_SHEN = ['东北','西北','西南','正南','东南','东北','西北','西南','正南','东南'];
  const CAI_SHEN = ['东北','东北','西南','西南','正北','正北','正东','正东','正南','正南'];
  const SHA_DIR = ['南','东','北','西','南','东','北','西','南','东','北','西'];
  const JIAN_CHU = ['建','除','满','平','定','执','破','危','成','收','开','闭'];
  const DUTY_GODS = ['青龙','明堂','天刑','朱雀','金匮','天德','白虎','玉堂','天牢','玄武','司命','勾陈'];
  const YELLOW_ROAD = new Set([0, 1, 4, 5, 7, 10]);

  const YI_TABLE = [
    '出行 · 上任 · 复盘规划 · 整理文档',
    '除旧 · 清理日志 · 重构优化 · 沐浴',
    '签约 · 归档备份 · 结盟协作 · 纳财',
    '修缮 · 代码评审 · 补全单测 · 巡检',
    '定案 · 架构评审 · 签约立项 · 交易',
    '执行 · 压测验证 · 捕捉排障 · 稳态发布',
    '治病 · 拆除旧模块 · 清理冗余 · 破局',
    '安床 · 灰度验证 · 容灾演练 · 祈福',
    '开市 · 正式上线 · 纳财签约 · 交付',
    '纳财 · 数据归档 · 知识沉淀 · 收尾',
    '开市 · 启动新项目 · 协作交流 · 出行',
    '补垣 · 静修学习 · 封板止损 · 复盘'
  ];
  const JI_TABLE = [
    '动土 · 盲目大改 · 仓促上线',
    '远行 · 无备删库 · 签大单',
    '动土 · 强制变更 · 忽略告警',
    '破土 · 跨夜发布 · 词讼',
    '诉讼 · 变更核心路由 · 远行',
    '移徙 · 跳过测试 · 贸然扩容',
    '嫁娶 · 生产直接改配置 · 签约',
    '登高 · 删表不留快照 · 远行',
    '词讼 · 忽略回滚预案 · 争执',
    '开市 · 临时加需求 · 动土',
    '安葬 · 暴露公网端口 · 破土',
    '开市 · 上线重大变更 · 远行'
  ];

  // 21st century (2001-2099) solar terms C-constants (Shouxing formula)
  const TERMS = [
    ['小寒',1,5.4055],['大寒',1,20.12],['立春',2,3.87],['雨水',2,18.73],
    ['惊蛰',3,5.63],['春分',3,20.646],['清明',4,4.81],['谷雨',4,20.1],
    ['立夏',5,5.52],['小满',5,21.04],['芒种',6,5.678],['夏至',6,21.37],
    ['小暑',7,7.108],['大暑',7,22.83],['立秋',8,7.5],['处暑',8,23.13],
    ['白露',9,7.646],['秋分',9,23.042],['寒露',10,8.318],['霜降',10,23.438],
    ['立冬',11,7.438],['小雪',11,22.36],['大雪',12,7.18],['冬至',12,21.94]
  ];

  function termDay(year, c) {
    const y = year % 100;
    return Math.floor(y * 0.2422 + c) - Math.floor((y - 1) / 4);
  }

  function buildYearTerms(year) {
    return TERMS.map(([name, m, c], idx) => ({
      name, idx, utc: Date.UTC(year, m - 1, termDay(year, c))
    }));
  }

  function shanghaiParts(now) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(now);
    const get = t => Number(parts.find(p => p.type === t)?.value || 0);
    return { y: get('year'), m: get('month'), d: get('day') };
  }

  function isoWeekNumber(y, m, d) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    const dayNum = dt.getUTCDay() || 7;
    dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
    return Math.ceil((((dt - yearStart) / 86400000) + 1) / 7);
  }

  function renderAlmanac() {
    const now = new Date();
    const { y, m, d } = shanghaiParts(now);
    const todayUtc = Date.UTC(y, m - 1, d);
    const weekday = new Date(todayUtc).getUTCDay();
    const weekNo = isoWeekNumber(y, m, d);

    $('#radar-almanac-date').textContent = m + '月' + d + '日';
    $('#radar-almanac-weekday').textContent = y + ' · ' + WEEKDAYS[weekday] + ' · 第 ' + weekNo + ' 周';

    // Exact day Ganzhi (2000-01-01 = 戊午, index 54)
    const diffDays = Math.round((todayUtc - Date.UTC(2000, 0, 1)) / 86400000);
    const dayGz = ((54 + diffDays) % 60 + 60) % 60;
    const dayStem = dayGz % 10;
    const dayBranch = dayGz % 12;
    const dayGzStr = STEMS[dayStem] + BRANCHES[dayBranch];

    // Solar terms & solar month branch (立春=寅2, 惊蛰=卯3 ... 小寒=丑1)
    const terms = [...buildYearTerms(y - 1).slice(-2), ...buildYearTerms(y), ...buildYearTerms(y + 1).slice(0, 2)];
    let currentTerm = terms[0];
    let nextTerm = terms[1];
    for (let i = 0; i < terms.length - 1; i++) {
      if (todayUtc >= terms[i].utc && todayUtc < terms[i + 1].utc) {
        currentTerm = terms[i];
        nextTerm = terms[i + 1];
        break;
      }
    }
    const sinceTerm = Math.round((todayUtc - currentTerm.utc) / 86400000);
    const untilNext = Math.round((nextTerm.utc - todayUtc) / 86400000);
    $('#radar-almanac-term').textContent = sinceTerm === 0
      ? '今日节气 · ' + currentTerm.name
      : currentTerm.name + '第' + (sinceTerm + 1) + '天 · 距' + nextTerm.name + untilNext + '天';

    // Lunar date via browser Intl Chinese calendar
    let lunarTitle = '';
    let lunarMonthIdx = m;
    try {
      const lParts = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', {
        timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric'
      }).formatToParts(now);
      const yearName = lParts.find(p => p.type === 'yearName')?.value || '';
      const monthVal = lParts.find(p => p.type === 'month')?.value || '';
      const dayVal = Number(lParts.find(p => p.type === 'day')?.value || 0);
      const zodiacIdx = yearName ? BRANCHES.indexOf(yearName.slice(-1)) : -1;
      const zodiac = zodiacIdx >= 0 ? ZODIACS[zodiacIdx] : '';
      const dayText = LUNAR_DAYS[dayVal] || (dayVal ? dayVal + '日' : '');
      lunarTitle = [yearName ? yearName + (zodiac ? zodiac + '年' : '年') : '', monthVal + dayText].filter(Boolean).join(' · ');
      const monthNames = ['正月','二月','三月','四月','五月','六月','七月','八月','九月','十月','冬月','十一月','腊月','十二月'];
      const cleanM = monthVal.replace('闰', '');
      const mi = monthNames.indexOf(cleanM);
      if (mi >= 0) lunarMonthIdx = mi <= 10 ? mi + 1 : mi === 11 ? 11 : 12;
    } catch {
      lunarTitle = '农历历法';
    }

    // Jian-Chu 12 duty cycle (solar month index from 立春=2)
    const solarMonthIdx = Math.floor(((currentTerm.idx - 2 + 24) % 24) / 2); // 0=寅月 ... 11=丑月
    const monthBranch = (solarMonthIdx + 2) % 12;
    const jianChuIdx = (dayBranch - monthBranch + 12) % 12;
    const godStartBranch = [0, 2, 4, 6, 8, 10][((lunarMonthIdx - 1) % 6 + 6) % 6];
    const godIdx = (dayBranch - godStartBranch + 12) % 12;
    const isYellow = YELLOW_ROAD.has(godIdx);

    const clashBranch = (dayBranch + 6) % 12;
    $('#radar-almanac-lunar').textContent = lunarTitle || (dayGzStr + '日');
    $('#radar-almanac-ganzhi').textContent =
      dayGzStr + '日 · ' + JIAN_CHU[jianChuIdx] + '日 · ' + DUTY_GODS[godIdx] + (isYellow ? '（黄道）' : '（黑道）');

    $('#radar-almanac-yi').textContent = YI_TABLE[jianChuIdx];
    $('#radar-almanac-ji').textContent = JI_TABLE[jianChuIdx];
    $('#radar-almanac-extra').textContent =
      '冲' + ZODIACS[clashBranch] + '煞' + SHA_DIR[dayBranch] + ' · 喜神' + XI_SHEN[dayStem] + ' · 财神' + CAI_SHEN[dayStem];

    // Year progress
    const yearStart = Date.UTC(y, 0, 1);
    const nextYearStart = Date.UTC(y + 1, 0, 1);
    const totalDays = Math.round((nextYearStart - yearStart) / 86400000);
    const passed = Math.round((todayUtc - yearStart) / 86400000) + 1;
    const pct = Math.min(100, Math.max(0, (passed / totalDays) * 100));
    $('#radar-year-pct').textContent = '今年 ' + pct.toFixed(1) + '%';
    $('#radar-year-fill').style.width = pct.toFixed(1) + '%';
    $('#radar-year-progress').title = y + ' 年已过 ' + passed + ' 天，剩余 ' + Math.max(0, totalDays - passed) + ' 天';
  }

  // Weather icon & WMO description mapping
  const WEATHER_SVGS = {
    sun: '<svg viewBox="0 0 36 36" fill="none"><circle cx="18" cy="18" r="7" fill="#f59e0b"/><path d="M18 4v4M18 28v4M4 18h4M28 18h4M8.1 8.1l2.8 2.8M25.1 25.1l2.8 2.8M8.1 27.9l2.8-2.8M25.1 10.9l2.8-2.8" stroke="#f59e0b" stroke-width="2.4" stroke-linecap="round"/></svg>',
    moon: '<svg viewBox="0 0 36 36" fill="none"><path d="M25.5 22.8A10.5 10.5 0 0 1 13.2 10.5a10.5 10.5 0 1 0 12.3 12.3Z" fill="#60a5fa" stroke="#3b82f6" stroke-width="1.6"/></svg>',
    partly: '<svg viewBox="0 0 36 36" fill="none"><circle cx="13" cy="13" r="5" fill="#f59e0b"/><path d="M13 4v2.5M4 13h2.5M6.6 6.6l1.8 1.8M19.4 6.6l-1.8 1.8" stroke="#f59e0b" stroke-width="2" stroke-linecap="round"/><path d="M11 27h15a5 5 0 0 0 .6-9.96A7 7 0 0 0 13 18.2 4.5 4.5 0 0 0 11 27Z" fill="#94a3b8" stroke="#64748b" stroke-width="1.4"/></svg>',
    cloud: '<svg viewBox="0 0 36 36" fill="none"><path d="M9.5 26.5h17a5.5 5.5 0 0 0 .7-10.95A7.8 7.8 0 0 0 12 16.5a5 5 0 0 0-2.5 10Z" fill="#94a3b8" stroke="#64748b" stroke-width="1.5"/></svg>',
    fog: '<svg viewBox="0 0 36 36" fill="none"><path d="M9 20h18a4.5 4.5 0 0 0 .6-8.96A6.5 6.5 0 0 0 14.5 12 4.5 4.5 0 0 0 9 20Z" fill="#94a3b8"/><path d="M7 24.5h22M10 28.5h16" stroke="#64748b" stroke-width="2.2" stroke-linecap="round"/></svg>',
    rain: '<svg viewBox="0 0 36 36" fill="none"><path d="M9 21h18a4.8 4.8 0 0 0 .6-9.55A7 7 0 0 0 13.8 12.2 4.6 4.6 0 0 0 9 21Z" fill="#64748b"/><path d="M13 24.5l-1.5 5M19 24.5l-1.5 5M25 24.5l-1.5 5" stroke="#3b82f6" stroke-width="2.2" stroke-linecap="round"/></svg>',
    snow: '<svg viewBox="0 0 36 36" fill="none"><path d="M9 21h18a4.8 4.8 0 0 0 .6-9.55A7 7 0 0 0 13.8 12.2 4.6 4.6 0 0 0 9 21Z" fill="#94a3b8"/><circle cx="13" cy="26.5" r="1.8" fill="#38bdf8"/><circle cx="19" cy="28.5" r="1.8" fill="#38bdf8"/><circle cx="25" cy="26.5" r="1.8" fill="#38bdf8"/></svg>',
    storm: '<svg viewBox="0 0 36 36" fill="none"><path d="M9 20.5h18a4.8 4.8 0 0 0 .6-9.55A7 7 0 0 0 13.8 11.7 4.6 4.6 0 0 0 9 20.5Z" fill="#475569"/><path d="M19 21l-3.5 6h3.2L17 32l6-7.5h-3.3L22 21h-3Z" fill="#f59e0b"/></svg>'
  };

  function describeWeather(code, isDay) {
    if (code === 0) return [isDay === 0 ? '晴夜' : '晴朗', isDay === 0 ? 'moon' : 'sun'];
    if (code === 1) return ['大部晴朗', isDay === 0 ? 'moon' : 'partly'];
    if (code === 2) return ['多云', 'partly'];
    if (code === 3) return ['阴天', 'cloud'];
    if (code === 45 || code === 48) return ['有雾', 'fog'];
    if ([51,53,55,56,57].includes(code)) return ['毛毛雨', 'rain'];
    if ([61,80].includes(code)) return ['小雨', 'rain'];
    if ([63,81].includes(code)) return ['中雨', 'rain'];
    if ([65,66,67,82].includes(code)) return ['大雨', 'rain'];
    if ([71,73,75,77,85,86].includes(code)) return ['降雪', 'snow'];
    if ([95,96,99].includes(code)) return ['雷阵雨', 'storm'];
    return ['多云', 'cloud'];
  }

  function weatherAdvice(temp, code, uv, wind) {
    const tips = [];
    if ([51,53,55,56,57,61,63,65,66,67,80,81,82,95,96,99].includes(code)) tips.push('有降水，外出记得带伞');
    else if ([71,73,75,77,85,86].includes(code)) tips.push('注意路面结冰防滑');
    else if (uv >= 6) tips.push('紫外线较强，注意防晒');
    else if (wind >= 30) tips.push('风力较大，注意防风');

    if (temp <= 5) tips.push('气温偏冷，注意添衣保暖');
    else if (temp <= 15) tips.push('体感偏凉，建议加件外套');
    else if (temp >= 32) tips.push('高温炎热，注意补水降温');
    else if (!tips.length) tips.push('体感舒适，适合专注写代码与巡检');
    return tips.join(' · ');
  }

  async function fetchJson(url, timeoutMs = 4800) {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw Error('HTTP ' + res.status);
    return res.json();
  }

  const citySelect = $('#radar-weather-city');
  const cityPrefKey = 'dosbat-weather-city';
  const regionNames = new Intl.DisplayNames(['zh-CN'], { type: 'region' });
  let detectedGeo = null;
  let activeTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
  let clockTimer = null;

  function updateClock() {
    const el = $('#radar-geo-clock');
    if (!el) return;
    try {
      const timeText = new Intl.DateTimeFormat('zh-CN', {
        timeZone: activeTimeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
      }).format(new Date());
      el.textContent = activeTimeZone + ' · ' + timeText;
    } catch {
      el.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    }
  }

  function startClock() {
    updateClock();
    if (!clockTimer) clockTimer = setInterval(() => { if (!document.hidden) updateClock(); }, 1000);
  }

  function parseManualCity(val) {
    if (!val || val === 'auto') return null;
    const [name, lat, lon] = val.split(',');
    const la = Number(lat), lo = Number(lon);
    if (!name || !Number.isFinite(la) || !Number.isFinite(lo)) return null;
    return { name, lat: la, lon: lo };
  }

  function renderWeatherData(data, loc) {
    const cur = data.current || {};
    const daily = data.daily || {};
    const temp = Math.round(cur.temperature_2m ?? 0);
    const feels = Math.round(cur.apparent_temperature ?? temp);
    const humidity = Math.round(cur.relative_humidity_2m ?? 0);
    const wind = Math.round(cur.wind_speed_10m ?? 0);
    const maxT = daily.temperature_2m_max?.[0];
    const minT = daily.temperature_2m_min?.[0];
    const uv = daily.uv_index_max?.[0] ?? 0;
    const [desc, iconKey] = describeWeather(cur.weather_code, cur.is_day);

    $('#radar-weather')?.classList.remove('is-loading');
    $('#radar-weather-icon').innerHTML = WEATHER_SVGS[iconKey] || WEATHER_SVGS.cloud;
    $('#radar-weather-temp').textContent = temp + '°C';
    $('#radar-weather-desc').textContent = desc;
    $('#radar-weather-loc').textContent = loc.name + (loc.auto ? ' · 自动定位' : loc.fallback ? ' · 默认参考城市' : ' · 已选城市');
    $('#radar-weather-range').textContent = (minT != null && maxT != null) ? Math.round(minT) + '°/' + Math.round(maxT) + '°' : '--';
    $('#radar-weather-feels').textContent = feels + '°C';
    $('#radar-weather-humidity').textContent = humidity + '%';
    $('#radar-weather-wind').textContent = wind + ' km/h';
    $('#radar-weather-tip').textContent = weatherAdvice(temp, cur.weather_code, uv, wind);
  }

  async function loadWeather(target, force = false) {
    const loc = target || { name: '北京', lat: 39.9042, lon: 116.4074, fallback: true };
    const cacheKey = 'dosbat-weather:' + loc.lat.toFixed(2) + ',' + loc.lon.toFixed(2);
    const lastKey = 'dosbat-weather-last-v1';
    let data = null;
    let staleShown = false;
    if (!force) {
      try {
        const cached = JSON.parse(localStorage.getItem(cacheKey) || sessionStorage.getItem(cacheKey) || 'null');
        if (cached && Date.now() - cached.ts < 30 * 60000) {
          data = cached.data;
        } else if (cached && Date.now() - cached.ts < 12 * 3600000 && cached.data) {
          renderWeatherData(cached.data, loc);
          staleShown = true;
        } else if (!target) {
          const last = JSON.parse(localStorage.getItem(lastKey) || 'null');
          if (last && Date.now() - last.ts < 12 * 3600000 && last.data && last.loc) {
            renderWeatherData(last.data, last.loc);
            staleShown = true;
          }
        }
      } catch {}
    }
    if (!data) {
      if (!staleShown) {
        $('#radar-weather')?.classList.add('is-loading');
        $('#radar-weather-desc').textContent = '更新中…';
      }
      try {
        const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + encodeURIComponent(loc.lat) +
          '&longitude=' + encodeURIComponent(loc.lon) +
          '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,is_day' +
          '&daily=temperature_2m_max,temperature_2m_min,uv_index_max&timezone=auto&forecast_days=1';
        data = await fetchJson(url, 5500);
        const payload = JSON.stringify({ ts: Date.now(), data, loc });
        try {
          sessionStorage.setItem(cacheKey, payload);
          localStorage.setItem(cacheKey, payload);
          localStorage.setItem(lastKey, payload);
        } catch {}
      } catch {
        $('#radar-weather')?.classList.remove('is-loading');
        if (!staleShown) {
          $('#radar-weather-icon').innerHTML = WEATHER_SVGS.cloud;
          $('#radar-weather-temp').textContent = '--°';
          $('#radar-weather-desc').textContent = '暂不可达';
          $('#radar-weather-loc').textContent = loc.name + ' · 可切换城市重试';
          $('#radar-weather-tip').textContent = '实时气象接口暂时不可达，可稍后点击右上角重试或切换城市。';
        }
        return;
      }
    }
    renderWeatherData(data, loc);
  }

  function renderGeo(row) {
    const cc = String(row.country_code || '').toUpperCase();
    let countryZh = row.country || '';
    if (/^[A-Z]{2}$/.test(cc)) {
      try { countryZh = regionNames.of(cc) || countryZh; } catch {}
    }
    const placeParts = [countryZh, row.region, row.city].filter(Boolean);
    const dedupPlace = placeParts.filter((v, i, arr) => i === 0 || v !== arr[i - 1]);
    const flagHost = $('#radar-geo-flag');
    flagHost.replaceChildren();
    if (/^[A-Z]{2}$/.test(cc)) {
      const img = document.createElement('img');
      img.className = 'radar-flag';
      img.src = new URL('flags/' + cc.toLowerCase() + '.svg', dataBase);
      img.alt = '';
      img.width = 22;
      img.height = 16;
      img.addEventListener('error', () => img.remove(), { once: true });
      flagHost.append(img);
    }
    $('#radar-geo-region').textContent = dedupPlace.join(' · ') || '已识别出口';
    $('#radar-geo-ip').textContent = row.ip;
    const copyBtn = $('#radar-ip-copy');
    copyBtn.hidden = false;
    copyBtn.dataset.ip = row.ip;
    const asnPart = row.asn ? 'AS' + String(row.asn).replace(/^AS/i, '') : '';
    const ispText = [asnPart, row.isp || row.organization].filter(Boolean).join(' · ') || '未知运营商';
    $('#radar-geo-isp').textContent = ispText;
    if (row.timezone) activeTimeZone = row.timezone;
    updateClock();
    $('#radar-ip-result').textContent = [row.ip, dedupPlace.join(' / '), ispText].filter(Boolean).join(' · ');
  }

  async function detectGeo(force = false) {
    const btn = $('#radar-ip-check');
    if (btn) btn.disabled = true;
    const geoCard = $('#radar-geo');
    const cacheKey = 'dosbat-daily-geo-v1';
    let row = null;
    let staleGeoShown = false;
    if (!force) {
      try {
        const cached = JSON.parse(localStorage.getItem(cacheKey) || sessionStorage.getItem(cacheKey) || 'null');
        if (cached && Date.now() - cached.ts < 30 * 60000) {
          row = cached.data;
        } else if (cached && Date.now() - cached.ts < 12 * 3600000 && cached.data) {
          detectedGeo = cached.data;
          renderGeo(cached.data);
          staleGeoShown = true;
        }
      } catch {}
    }

    // Start weather immediately with manual or cached/default city so it never waits 9s on Geo!
    const manualInitial = parseManualCity(citySelect?.value);
    if (manualInitial) {
      loadWeather(manualInitial, force);
    } else if (detectedGeo && Number.isFinite(detectedGeo.latitude) && Number.isFinite(detectedGeo.longitude)) {
      const cityLabel = detectedGeo.city || detectedGeo.region || detectedGeo.country || '当前位置';
      loadWeather({ name: cityLabel, lat: detectedGeo.latitude, lon: detectedGeo.longitude, auto: true }, force);
    } else {
      loadWeather(null, false);
    }

    if (!row) {
      if (!staleGeoShown) {
        geoCard?.classList.add('is-loading');
        $('#radar-geo-region').textContent = '正在检测出口网络…';
      }
      try {
        const raw = await fetchJson('https://api.ip.sb/geoip', 3800);
        if (typeof raw.ip === 'string') {
          row = {
            ip: raw.ip,
            country: raw.country,
            country_code: raw.country_code,
            region: raw.region,
            city: raw.city,
            latitude: Number(raw.latitude),
            longitude: Number(raw.longitude),
            asn: raw.asn,
            isp: raw.isp || raw.asn_organization || raw.organization,
            timezone: raw.timezone
          };
        }
      } catch {}
      if (!row) {
        try {
          const raw2 = await fetchJson('https://ipwho.is/', 3800);
          if (raw2 && raw2.success !== false && typeof raw2.ip === 'string') {
            row = {
              ip: raw2.ip,
              country: raw2.country,
              country_code: raw2.country_code,
              region: raw2.region,
              city: raw2.city,
              latitude: Number(raw2.latitude),
              longitude: Number(raw2.longitude),
              asn: raw2.connection?.asn,
              isp: raw2.connection?.isp || raw2.connection?.org,
              timezone: raw2.timezone?.id
            };
          }
        } catch {}
      }
      if (row) {
        const payload = JSON.stringify({ ts: Date.now(), data: row });
        try {
          sessionStorage.setItem(cacheKey, payload);
          localStorage.setItem(cacheKey, payload);
        } catch {}
      }
    }

    geoCard?.classList.remove('is-loading');
    if (btn) btn.disabled = false;
    if (row) {
      detectedGeo = row;
      renderGeo(row);
      if (!manualInitial && Number.isFinite(row.latitude) && Number.isFinite(row.longitude)) {
        const cityLabel = row.city || row.region || row.country || '当前位置';
        loadWeather({ name: cityLabel, lat: row.latitude, lon: row.longitude, auto: true }, force);
      }
    } else if (!staleGeoShown) {
      $('#radar-geo-region').textContent = '当前网络暂无法探测所属地';
      $('#radar-geo-ip').textContent = '点击右上角重试';
      $('#radar-geo-isp').textContent = '浏览器直连 IP.SB / ipwho.is 未响应';
      $('#radar-ip-result').textContent = '出口信息暂不可用，可稍后重试。';
    }
  }

  // Restore saved city preference
  if (citySelect) {
    try {
      const saved = localStorage.getItem(cityPrefKey);
      if (saved && [...citySelect.options].some(o => o.value === saved)) citySelect.value = saved;
    } catch {}
    citySelect.addEventListener('change', () => {
      try { localStorage.setItem(cityPrefKey, citySelect.value); } catch {}
      const manual = parseManualCity(citySelect.value);
      if (manual) loadWeather(manual, false);
      else if (detectedGeo && Number.isFinite(detectedGeo.latitude)) {
        loadWeather({ name: detectedGeo.city || detectedGeo.region || '当前位置', lat: detectedGeo.latitude, lon: detectedGeo.longitude, auto: true }, false);
      } else detectGeo(false);
    });
  }

  $('#radar-ip-check')?.addEventListener('click', () => detectGeo(true));
  $('#radar-ip-copy')?.addEventListener('click', async event => {
    const btn = event.currentTarget;
    const ip = btn.dataset.ip;
    if (!ip) return;
    try {
      await navigator.clipboard.writeText(ip);
      btn.textContent = '已复制 ✓';
      setTimeout(() => { btn.textContent = '复制 IP'; }, 1500);
    } catch {
      btn.textContent = '复制失败';
    }
  });

  // ==================== ON THIS DAY (历史上的今日) ====================
  const historyBody = $('#radar-history-body');
  const historyDateBadge = $('#radar-history-date');
  const historyMeta = $('#radar-history-meta');
  const historyPrev = $('#radar-history-prev');
  const historyNext = $('#radar-history-next');
  const historyToday = $('#radar-history-today');
  const historyTabs = [...root.querySelectorAll('[data-history-tab]')];
  let historyOffset = 0;
  let historyFilter = 'all';
  let historySnapshot = null;
  let historySnapshotPromise = null;
  const historyLiveCache = new Map();

  function historyParts(offset) {
    const dt = new Date(Date.now() + offset * 86400000);
    const { m, d } = shanghaiParts(dt);
    const mm = String(m).padStart(2, '0');
    const dd = String(d).padStart(2, '0');
    return { m, d, mm, dd, key: mm + '-' + dd };
  }

  async function getHistorySnapshot() {
    if (historySnapshot) return historySnapshot;
    if (!historySnapshotPromise) {
      historySnapshotPromise = fetch(new URL('onthisday.json', dataBase), { signal: AbortSignal.timeout(8000) })
        .then(r => (r.ok ? r.json() : null))
        .catch(() => null);
    }
    historySnapshot = await historySnapshotPromise;
    return historySnapshot;
  }

  function formatWikiYear(y) {
    const n = Number(y);
    if (!Number.isFinite(n) || n === 0) return '—';
    return n < 0 ? '前' + Math.abs(n) : String(n);
  }

  function mapWikiItems(arr, limit = 8) {
    const score = item => (item.pages?.length || 0) * 30 + (item.pages?.[0]?.extract?.length || 0) + (item.pages?.[0]?.thumbnail ? 120 : 0) + (item.year < 1990 ? 50 : 0);
    return [...(Array.isArray(arr) ? arr : [])]
      .filter(x => x && x.text && Number.isFinite(Number(x.year)))
      .sort((a, b) => score(b) - score(a))
      .slice(0, limit)
      .sort((a, b) => Number(b.year) - Number(a.year))
      .map(x => {
        const p = x.pages?.[0];
        const title = String(x.text || '').replace(/（圖）|\(圖\)/g, '').trim();
        const desc = p?.description ? String(p.description).trim().slice(0, 72) : '';
        const url = p?.content_urls?.desktop?.page || '';
        return { year: formatWikiYear(x.year), title, desc, url };
      });
  }

  async function fetchLiveHistory(mm, dd) {
    const key = mm + '-' + dd;
    if (historyLiveCache.has(key)) return historyLiveCache.get(key);
    try {
      const cached = sessionStorage.getItem('dosbat-otd-' + key);
      if (cached) {
        const parsed = JSON.parse(cached);
        historyLiveCache.set(key, parsed);
        return parsed;
      }
    } catch {}
    const endpoints = [
      `https://api.wikimedia.org/feed/v1/wikipedia/zh/onthisday/all/${mm}/${dd}`,
      `https://zh.wikipedia.org/api/rest_v1/feed/onthisday/all/${mm}/${dd}`
    ];
    for (const url of endpoints) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(9000) });
        if (!res.ok) continue;
        const data = await res.json();
        const selected = mapWikiItems(data.selected, 5);
        const moreEvents = mapWikiItems(data.events, 8).filter(e => !selected.some(s => s.year === e.year && s.title.slice(0, 10) === e.title.slice(0, 10)));
        const entry = {
          events: [...selected, ...moreEvents].slice(0, 8),
          births: mapWikiItems(data.births, 8),
          deaths: mapWikiItems(data.deaths, 8),
          source: '维基百科 OnThisDay'
        };
        historyLiveCache.set(key, entry);
        try { sessionStorage.setItem('dosbat-otd-' + key, JSON.stringify(entry)); } catch {}
        return entry;
      } catch {}
    }
    return null;
  }

  function buildHistoryCol(catKey, label, items, limit) {
    const col = document.createElement('section');
    col.className = 'radar-history-col';
    col.dataset.cat = catKey;
    const head = document.createElement('div');
    head.className = 'radar-history-col-head';
    const h3 = document.createElement('h3');
    h3.className = 'radar-history-col-title';
    const dot = document.createElement('span');
    dot.className = 'radar-history-dot';
    dot.setAttribute('aria-hidden', 'true');
    h3.append(dot, document.createTextNode(label));
    const count = document.createElement('span');
    count.className = 'radar-history-col-count';
    count.textContent = items.length + ' 条';
    head.append(h3, count);
    col.append(head);

    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'radar-note';
      empty.textContent = '当日暂无该分类收录。';
      col.append(empty);
      return col;
    }

    const ul = document.createElement('ul');
    ul.className = 'radar-history-list';
    for (const item of items.slice(0, limit)) {
      const li = document.createElement('li');
      li.className = 'radar-history-item';
      const yr = document.createElement('span');
      yr.className = 'radar-history-year';
      yr.textContent = item.year || '—';
      const box = document.createElement('div');
      box.className = 'radar-history-text';
      if (item.url && /^https?:\/\//i.test(item.url)) {
        const a = document.createElement('a');
        a.className = 'radar-history-link';
        a.href = item.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = item.title;
        box.append(a);
      } else {
        const span = document.createElement('span');
        span.className = 'radar-history-plain';
        span.textContent = item.title;
        box.append(span);
      }
      if (item.desc) {
        const p = document.createElement('p');
        p.className = 'radar-history-desc';
        p.textContent = item.desc;
        box.append(p);
      }
      li.append(yr, box);
      ul.append(li);
    }
    col.append(ul);
    return col;
  }

  async function renderHistory() {
    if (!historyBody) return;
    const info = historyParts(historyOffset);
    if (historyDateBadge) {
      historyDateBadge.textContent = info.m + '月' + info.d + '日' + (historyOffset === 0 ? ' · 今日' : '');
    }
    if (historyToday) historyToday.hidden = historyOffset === 0;

    let data = null;
    let sourceLabel = '';
    const snap = await getHistorySnapshot();
    if (snap?.days?.[info.key]) {
      data = snap.days[info.key];
      sourceLabel = snap.source || '百度百科';
    } else {
      historyBody.classList.remove('is-single');
      historyBody.replaceChildren(Object.assign(document.createElement('p'), { className: 'radar-note', textContent: `正在查询 ${info.m}月${info.d}日 历史资料…` }));
      data = await fetchLiveHistory(info.mm, info.dd);
      sourceLabel = data?.source || '维基百科 OnThisDay';
    }

    if (!data) {
      historyBody.classList.remove('is-single');
      historyBody.replaceChildren(Object.assign(document.createElement('p'), { className: 'radar-note', textContent: '当前网络无法加载非快照窗口的历史数据，可点击「回今日」查看已内置的近 15 天历史快照。' }));
      return;
    }

    const defs = [
      ['events', '历史大事件', data.events || []],
      ['births', '重要人物出生', data.births || []],
      ['deaths', '重要人物逝世', data.deaths || []]
    ];
    const single = historyFilter !== 'all';
    historyBody.classList.toggle('is-single', single);
    const activeDefs = single ? defs.filter(([k]) => k === historyFilter) : defs;
    const limit = single ? 10 : 4;
    historyBody.replaceChildren(...activeDefs.map(([k, label, list]) => buildHistoryCol(k, label, list, limit)));

    if (historyMeta) {
      const total = (data.events?.length || 0) + (data.births?.length || 0) + (data.deaths?.length || 0);
      historyMeta.textContent = `数据来源：${sourceLabel} · 共收录 ${total} 条（大事件 ${data.events?.length || 0} / 出生 ${data.births?.length || 0} / 逝世 ${data.deaths?.length || 0}），点击标题查阅百科词条。`;
    }
  }

  historyTabs.forEach(btn => btn.addEventListener('click', () => {
    historyFilter = btn.dataset.historyTab || 'all';
    historyTabs.forEach(b => {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    renderHistory();
  }));
  historyPrev?.addEventListener('click', () => { historyOffset -= 1; renderHistory(); });
  historyNext?.addEventListener('click', () => { historyOffset += 1; renderHistory(); });
  historyToday?.addEventListener('click', () => { historyOffset = 0; renderHistory(); });

  renderAlmanac();
  renderHistory();
  startClock();
  detectGeo(false);
})();
