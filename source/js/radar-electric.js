(() => {
  'use strict';
  const wb = window.DosbatWB;
  if (!wb || wb.section !== 'electric') return;
  const { root, section, csvStore, copyStore, dlStore, el, renderTable, renderKv, downloadText, toCsv, copyText, cleanHost, cleanUrl, fetchJson, queryDoh } = wb;

  // ==================== ELECTRICAL & LOW-VOLTAGE WORKBENCH ====================
  if (section === 'electric') {
    const breakerSpecs = [6, 10, 16, 20, 25, 32, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250];
    const cuCableTable = [
      [1.5, 16], [2.5, 25], [4, 32], [6, 42], [10, 60], [16, 80], [25, 105],
      [35, 130], [50, 160], [70, 205], [95, 250], [120, 290], [150, 330], [185, 375], [240, 440]
    ];
    const eia96Base = [
      100,102,105,107,110,113,115,118,121,124,127,130,133,137,140,143,147,150,154,158,162,165,169,174,
      178,182,187,191,196,200,205,210,215,221,226,232,237,243,249,255,261,267,274,280,287,294,301,309,
      316,324,332,340,348,357,365,374,383,392,402,412,422,432,442,453,464,475,487,499,511,523,536,549,
      562,576,590,604,619,634,649,665,681,698,715,732,750,768,787,806,825,845,866,887,909,931,953,976
    ];
    const eia96Mul = { Z: 0.001, Y: 0.01, R: 0.01, X: 0.1, S: 0.1, A: 1, B: 10, H: 10, C: 100, D: 1000, E: 10000, F: 100000 };
    function fmtOhm(ohms) {
      if (ohms >= 1e6) return (ohms / 1e6).toFixed(2).replace(/\.00$/, '') + ' MΩ';
      if (ohms >= 1e3) return (ohms / 1e3).toFixed(2).replace(/\.00$/, '') + ' kΩ';
      return ohms.toFixed(2).replace(/\.00$/, '') + ' Ω';
    }
    function decodeSmd(code) {
      const s = String(code || '').trim().toUpperCase();
      if (!s) return null;
      if (/^\d*R\d*$/.test(s) && s !== 'R') return { val: parseFloat(s.replace('R', '.')), rule: 'R 小数点标识' };
      if (/^\d{3}$/.test(s)) return { val: parseInt(s.slice(0, 2), 10) * Math.pow(10, parseInt(s[2], 10)), rule: '3 位标准贴片码 (±5%)' };
      if (/^\d{4}$/.test(s)) return { val: parseInt(s.slice(0, 3), 10) * Math.pow(10, parseInt(s[3], 10)), rule: '4 位精密贴片码 (±1%)' };
      const m = s.match(/^(\d{2})([A-Z])$/);
      if (m) {
        const idx = parseInt(m[1], 10) - 1;
        if (idx >= 0 && idx < 96 && eia96Mul[m[2]] != null) {
          return { val: eia96Base[idx] * eia96Mul[m[2]], rule: 'EIA-96 1% 精密码' };
        }
      }
      return null;
    }

    async function runElec(form) {
      const type = form.dataset.elecForm;
      const out = root.querySelector('[data-elec-out="' + type + '"]');
      try {
        if (type === 'power') {
          const phase = Number(form.phase.value);
          const kw = Number(form.kw.value);
          const pf = Number(form.pf.value);
          const isMotor = form.load.value === 'motor';
          const u = phase === 3 ? 380 : 220;
          const current = phase === 3 ? (kw * 1000) / (Math.sqrt(3) * u * pf) : (kw * 1000) / (u * pf);
          const factor = isMotor ? 1.5 : 1.25;
          const breaker = breakerSpecs.find(b => b >= current * factor) || Math.ceil(current * factor);
          const curve = isMotor ? 'D 型（抗启动冲击）或配电机保护型塑壳' : 'C 型（常规配电/照明）';
          const contactor = breakerSpecs.find(b => b >= current * (isMotor ? 1.3 : 1.15)) || breaker;
          out.replaceChildren(renderKv([
            ['计算工作电流 (Ic)', current.toFixed(2) + ' A'],
            ['视在功率 (S)', (kw / pf).toFixed(2) + ' kVA（有功 ' + kw + ' kW · cosφ=' + pf + '）'],
            ['推荐断路器额定电流', breaker + ' A（按 ' + factor + '× 安全系数）'],
            ['脱扣曲线建议', curve],
            ['交流接触器建议', contactor + ' A（AC-3 级）'],
            ['热继电器整定范围', (current * 0.95).toFixed(1) + ' A ~ ' + (current * 1.15).toFixed(1) + ' A']
          ]));
        } else if (type === 'cable') {
          const phase = Number(form.phase.value);
          const isCu = form.material.value === 'cu';
          const kw = Number(form.kw.value);
          const len = Number(form.length.value);
          const pf = Number(form.pf.value);
          const u = phase === 3 ? 380 : 220;
          const rho = isCu ? 0.0175 : 0.0283;
          const current = phase === 3 ? (kw * 1000) / (Math.sqrt(3) * u * pf) : (kw * 1000) / (u * pf);
          const table = cuCableTable.map(([s, amp]) => [s, isCu ? amp : Math.round(amp * 0.78)]);
          const ampPick = table.find(([, amp]) => amp >= current * 1.15) || table[table.length - 1];
          let dropPick = table[table.length - 1];
          const rows = table.filter(([s]) => s >= Math.max(1.5, ampPick[0] * 0.5)).slice(0, 7).map(([s, amp]) => {
            const du = phase === 3 ? (Math.sqrt(3) * current * len * rho * pf) / s : (2 * current * len * rho * pf) / s;
            const pct = (du / u) * 100;
            const ok = amp >= current * 1.1 && pct <= 5;
            if (ok && dropPick === table[table.length - 1] && s < dropPick[0]) dropPick = [s, amp];
            return [s + ' mm²', amp + ' A', du.toFixed(2) + ' V', pct.toFixed(2) + '%', ok ? '符合规范' : (amp < current * 1.1 ? '载流不足' : '压降超 5%')];
          });
          const best = table.find(([s, amp]) => {
            const du = phase === 3 ? (Math.sqrt(3) * current * len * rho * pf) / s : (2 * current * len * rho * pf) / s;
            return amp >= current * 1.15 && (du / u) * 100 <= 5;
          }) || table[table.length - 1];
          const bestDu = phase === 3 ? (Math.sqrt(3) * current * len * rho * pf) / best[0] : (2 * current * len * rho * pf) / best[0];
          out.replaceChildren(
            renderKv([
              ['计算电流 / 距离', current.toFixed(2) + ' A · ' + len + ' m（' + (isCu ? '铜芯' : '铝芯') + ' ' + (phase === 3 ? '三相380V' : '单相220V') + '）'],
              ['推荐国标截面积', best[0] + ' mm²（允许载流 ' + best[1] + ' A）'],
              ['实算电压降 (ΔU)', bestDu.toFixed(2) + ' V（占比 ' + ((bestDu / u) * 100).toFixed(2) + '%，规范要求 ≤ 5%）']
            ]),
            renderTable(['国标截面', '参考载流量', '压降 (V)', '压降率', '合规评估'], rows)
          );
        } else if (type === 'ups') {
          const kw = Number(form.kw.value);
          const dc = Number(form.dc.value);
          const ah = Number(form.ah.value);
          const groups = Number(form.groups.value);
          const eff = Number(form.eff.value);
          const cells = Math.round(dc / 12);
          const dcCurrent = (kw * 1000) / (dc * eff);
          const totalAh = ah * groups;
          // Peukert-adjusted realistic lead-acid usable capacity factor (~0.75 at high C-rate, up to 0.9 at low C-rate)
          const cRate = dcCurrent / totalAh;
          const usableFactor = Math.max(0.55, Math.min(0.92, 0.92 - cRate * 0.25));
          const hoursFull = (totalAh * usableFactor) / dcCurrent;
          const minsFull = Math.round(hoursFull * 60);
          const minsHalf = Math.round(minsFull * 2.25);
          const recKva = Math.ceil((kw / 0.8) / 5) * 5;
          out.replaceChildren(renderKv([
            ['直流放电电流', dcCurrent.toFixed(1) + ' A（倍率 ' + cRate.toFixed(2) + 'C）'],
            ['电池总配置', cells + ' 节串联 × ' + groups + ' 组并联 = 共 ' + (cells * groups) + ' 节（12V ' + ah + 'Ah）'],
            ['满载预估后备时长', Math.floor(minsFull / 60) + ' 小时 ' + (minsFull % 60) + ' 分钟（约 ' + minsFull + ' 分钟）'],
            ['半载（50%）预估时长', Math.floor(minsHalf / 60) + ' 小时 ' + (minsHalf % 60) + ' 分钟（约 ' + minsHalf + ' 分钟）'],
            ['推荐 UPS 额定容量', '≥ ' + Math.max(recKva, Math.ceil(kw / 0.8)) + ' kVA（按 0.8 负载率留余量）']
          ]));
        } else if (type === 'cctv') {
          const cams = Number(form.cams.value);
          const mbps = Number(form.bitrate.value);
          const days = Number(form.days.value);
          const poew = Number(form.poew.value);
          const totalMbps = cams * mbps;
          const gbPerDay = (totalMbps * 86400) / 8 / 1024;
          const totalTbNet = (gbPerDay * days) / 1024;
          const rawTb = totalTbNet / 0.91;
          const disks8t = Math.ceil(rawTb / 8) + 1; // +1 for RAID5 parity
          const totalPoeW = cams * poew;
          const switchBudget = Math.ceil(totalPoeW * 1.25);
          out.replaceChildren(renderKv([
            ['总视频码率带宽', totalMbps + ' Mbps（约 ' + (totalMbps / 8).toFixed(1) + ' MB/s，建议上联千兆/万兆口）'],
            ['每日录像增量', gbPerDay.toFixed(1) + ' GB / 天'],
            [days + ' 天净存储 / 标称硬盘', totalTbNet.toFixed(2) + ' TB（净） → 需标称 ' + rawTb.toFixed(2) + ' TB（按 0.91 折算）'],
            ['8TB 企业监控盘（RAID5）', '需 ' + disks8t + ' 块（含 1 块校验盘，可用约 ' + ((disks8t - 1) * 8 * 0.91).toFixed(1) + ' TB）'],
            ['PoE 总功耗 / 交换机预算', totalPoeW.toFixed(0) + ' W → 建议选配 ≥ ' + switchBudget + ' W PoE+ 整机功率']
          ]));
        } else if (type === 'signal') {
          const sigType = form.type.value;
          const val = Number(form.val.value);
          const lo = Number(form.min.value);
          const hi = Number(form.max.value);
          const unit = (form.unit.value || '').trim();
          const [sMin, sMax, sUnit] = sigType === '4-20' ? [4, 20, 'mA'] : sigType === '0-10' ? [0, 10, 'V'] : [1, 5, 'V'];
          const ratio = (val - sMin) / (sMax - sMin);
          const eng = lo + ratio * (hi - lo);
          const s7 = Math.round(ratio * 27648);
          const mitsu = Math.round(ratio * 4000);
          const adc12 = Math.round(ratio * 4095);
          const status = val < sMin * 0.9 ? '⚠️ 低于量程下限（疑似传感器断线/掉电）' : val > sMax * 1.02 ? '⚠️ 超出量程上限（溢出告警）' : '正常量程内';
          out.replaceChildren(renderKv([
            ['换算工程量', eng.toFixed(4) + (unit ? ' ' + unit : '') + '（量程百分比 ' + (ratio * 100).toFixed(2) + '%）'],
            ['通道状态诊断', status],
            ['西门子 S7-1200/1500 码值', s7 + '（0 ~ 27648）'],
            ['三菱 FX/Q 系列码值', mitsu + '（0 ~ 4000）'],
            ['通用 12-bit ADC 码值', adc12 + '（0 ~ 4095）'],
            ['信号规格', sigType + ' ' + sUnit + ' → 对应 ' + lo + ' ~ ' + hi + ' ' + unit]
          ]));
        } else if (type === 'resistor') {
          const smdRes = decodeSmd(form.smd.value);
          const uIn = form.u.value !== '' ? Number(form.u.value) : null;
          const iIn = form.i.value !== '' ? Number(form.i.value) : null;
          const rIn = form.r.value !== '' ? Number(form.r.value) : (smdRes ? smdRes.val : null);
          let u = uIn, i = iIn, r = rIn;
          if (u != null && r != null && r > 0 && i == null) i = u / r;
          else if (u != null && i != null && i > 0 && r == null) r = u / i;
          else if (i != null && r != null && u == null) u = i * r;
          const p = (u != null && i != null) ? u * i : null;
          const rows = [];
          if (form.smd.value.trim()) {
            rows.push(['贴片电阻丝印 (' + form.smd.value.trim().toUpperCase() + ')', smdRes ? fmtOhm(smdRes.val) + '（' + smdRes.rule + '）' : '未能识别该丝印格式']);
          }
          if (u != null && i != null && r != null) {
            const pRec = p <= 0.125 ? '0805 (1/8W)' : p <= 0.25 ? '1206 / 1/4W 色环' : p <= 0.5 ? '1/2W 金属膜' : p <= 2 ? '2W~3W 氧化膜' : '≥ ' + Math.ceil(p * 2) + 'W 水泥/铝壳电阻';
            rows.push(
              ['电压 U', u.toFixed(3).replace(/\.?0+$/, '') + ' V'],
              ['电流 I', i >= 1 ? i.toFixed(3) + ' A' : (i * 1000).toFixed(2) + ' mA'],
              ['电阻 R', fmtOhm(r)],
              ['耗散功率 P', p >= 1 ? p.toFixed(3) + ' W' : (p * 1000).toFixed(2) + ' mW'],
              ['推荐电阻功率封装（2×余量）', pRec]
            );
          } else {
            rows.push(['欧姆定律提示', '请任意输入 U / I / R 中的两项进行求解']);
          }
          out.replaceChildren(renderKv(rows));
        } else if (type === 'motor') {
          const kw = Number(form.kw.value);
          const pf1 = Number(form.pf1.value);
          const pf2 = Number(form.pf2.value);
          const kva = Number(form.kva.value);
          const iRated = (kw * 1000) / (Math.sqrt(3) * 380 * pf1);
          const iDol = iRated * 6.5;
          const iYd = iDol / 3;
          const tan1 = Math.tan(Math.acos(pf1));
          const tan2 = Math.tan(Math.acos(pf2));
          const qc = Math.max(0, kw * (tan1 - tan2));
          const loadBefore = ((kw / pf1) / kva) * 100;
          const loadAfter = ((kw / pf2) / kva) * 100;
          out.replaceChildren(renderKv([
            ['380V 额定电流 (In)', iRated.toFixed(2) + ' A'],
            ['直接全压启动电流 (~6.5×)', iDol.toFixed(1) + ' A（建议 ≤15kW 使用）'],
            ['星三角降压启动电流 (~1/3)', iYd.toFixed(1) + ' A（启动转矩同步降为 1/3）'],
            ['需装无功补偿电容 (Qc)', qc.toFixed(1) + ' kVar（cosφ ' + pf1 + ' → ' + pf2 + '）'],
            ['变压器负载率变化 (' + kva + ' kVA)', loadBefore.toFixed(1) + '% → 补偿后 ' + loadAfter.toFixed(1) + '%（释放视在容量 ' + ((kw / pf1) - (kw / pf2)).toFixed(1) + ' kVA）']
          ]));
        } else if (type === 'solar') {
          out.replaceChildren(el('p', '正在调用 Open-Meteo 太阳能辐照 API 测算…', 'radar-note'));
          const city = form.city.value.trim();
          const kwp = Number(form.kwp.value);
          const pr = Number(form.pr.value);
          const geo = await fetchJson('https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(city) + '&count=1&language=zh&format=json');
          const loc = geo.results?.[0];
          if (!loc) throw Error('未找到城市：' + city);
          const sf = await fetchJson(
            'https://api.open-meteo.com/v1/forecast?latitude=' + loc.latitude + '&longitude=' + loc.longitude +
            '&daily=shortwave_radiation_sum,sunshine_duration,sunrise,sunset&timezone=auto'
          );
          const daily = sf.daily || {};
          let sumKwh = 0;
          const rows = (daily.time || []).map((t, i) => {
            const mj = Number(daily.shortwave_radiation_sum?.[i] || 0);
            const psh = mj / 3.6; // MJ/m² -> kWh/m² (Peak Sun Hours)
            const kwh = psh * kwp * pr;
            sumKwh += kwh;
            const sunH = (Number(daily.sunshine_duration?.[i] || 0) / 3600).toFixed(1);
            return [t, mj.toFixed(1) + ' MJ/m²', psh.toFixed(2) + ' h', sunH + ' h', kwh.toFixed(1) + ' kWh'];
          });
          out.replaceChildren(
            renderKv([
              ['测算地点', [loc.name, loc.admin1, loc.country].filter(Boolean).join(' · ')],
              ['装机容量 / 系统效率', kwp + ' kWp · PR = ' + (pr * 100).toFixed(0) + '%'],
              ['未来 7 天预计总发电量', sumKwh.toFixed(1) + ' kWh（日均 ' + (sumKwh / Math.max(1, rows.length)).toFixed(1) + ' kWh）'],
              ['预计 7 天 CO₂ 减排', (sumKwh * 0.5703).toFixed(1) + ' kg（按国家电网碳排因子 0.5703 kg/kWh）']
            ]),
            renderTable(['日期', '总太阳辐照', '满发等效时', '日照时长', '预计发电量'], rows)
          );
        }
      } catch (err) {
        out.replaceChildren(el('p', '计算或查询失败：' + (err.message || err), 'radar-error'));
      }
    }

    root.querySelectorAll('[data-elec-form]').forEach(form => {
      form.addEventListener('submit', e => { e.preventDefault(); runElec(form); });
      if (form.dataset.elecForm !== 'solar') runElec(form);
    });
  }
})();
