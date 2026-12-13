(() => {
  'use strict';
  const root = document.querySelector('.radar');
  if (!root || root.dataset.radarKey !== 'finance') return;

  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }

  function fmtMoney(n) {
    const num = Number.isFinite(n) ? n : 0;
    return num.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtCny(n) {
    return '¥ ' + fmtMoney(n);
  }

  function fmtPct(n) {
    return (Number.isFinite(n) ? n : 0).toFixed(2) + '%';
  }

  function renderKv(pairs) {
    const dl = el('dl', null, 'wb-kv-grid');
    for (const [k, v] of pairs) {
      dl.append(el('dt', k), el('dd', v == null || v === '' ? '—' : String(v)));
    }
    return dl;
  }

  function renderTable(headers, rows) {
    const wrap = el('div', null, 'radar-table-wrap');
    const tbl = el('table', null, 'radar-table');
    const head = tbl.createTHead().insertRow();
    for (const h of headers) head.append(el('th', h));
    const body = tbl.createTBody();
    for (const row of rows) {
      const tr = body.insertRow();
      for (const cell of row) {
        const td = tr.insertCell();
        if (cell instanceof Node) {
          td.append(cell);
        } else {
          const text = cell == null || cell === '' ? '—' : String(cell);
          td.textContent = text;
          if (/^[¥￥\-+]?\s*[\d,]+(\.\d+)?\s*(%|元|万|期|年|个月)?$/.test(text.trim())) {
            td.classList.add('radar-num-cell');
          }
        }
      }
    }
    wrap.append(tbl);
    return wrap;
  }

  // ==================== 1. RMB UPPERCASE CONVERTER (PBOC STANDARD) ====================
  const CN_DIGITS = ['零', '壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖'];
  const CN_RADICES = ['', '拾', '佰', '仟'];
  const CN_BIG = ['', '万', '亿'];

  function rmbToUpper(rawInput) {
    const cleaned = String(rawInput ?? '').trim().replace(/[￥¥,\s，]/g, '');
    if (!cleaned || !/^[+-]?\d+(\.\d+)?$/.test(cleaned)) {
      return { error: '请输入合法数字金额（如 12345.67 或 100,050.00）。' };
    }
    const negative = cleaned.startsWith('-');
    const unsigned = cleaned.replace(/^[+-]/, '');
    const [intRaw, decRaw = ''] = unsigned.split('.');
    const intTrim = intRaw.replace(/^0+(?=\d)/, '');
    if (intTrim.length > 12) {
      return { error: '整数部分超出财务大写上限（最高支持 9999 亿元，共 12 位整数）。' };
    }
    const paddedDec = (decRaw + '000').slice(0, 3);
    let totalCents = BigInt(intTrim || '0') * 100n + BigInt(paddedDec.slice(0, 2));
    if (Number(paddedDec[2]) >= 5) totalCents += 1n;
    if (totalCents >= 100000000000000n) {
      return { error: '进位后超出 9999 亿元上限。' };
    }
    const yuanBig = totalCents / 100n;
    const centsNum = Number(totalCents % 100n);
    const jiao = Math.floor(centsNum / 10);
    const fen = centsNum % 10;
    const numericVal = Number(totalCents) / 100 * (negative ? -1 : 1);

    if (totalCents === 0n) {
      return { upper: '零元整', formatted: '¥ 0.00', numeric: 0, contract: '人民币零元整（¥0.00）' };
    }

    let intPart = '';
    if (yuanBig > 0n) {
      const s = yuanBig.toString();
      const groups = [];
      for (let i = s.length; i > 0; i -= 4) {
        groups.unshift(s.slice(Math.max(0, i - 4), i));
      }
      let needZeroBeforeGroup = false;
      groups.forEach((grp, idx) => {
        const gVal = Number(grp);
        const bigUnit = CN_BIG[groups.length - 1 - idx];
        if (gVal === 0) {
          if (intPart) needZeroBeforeGroup = true;
          return;
        }
        let gStr = '';
        let zeroPending = false;
        for (let i = 0; i < grp.length; i++) {
          const d = Number(grp[i]);
          const pos = grp.length - 1 - i;
          if (d === 0) {
            if (gStr) zeroPending = true;
          } else {
            if (zeroPending) {
              gStr += '零';
              zeroPending = false;
            }
            gStr += CN_DIGITS[d] + CN_RADICES[pos];
          }
        }
        if (intPart && (needZeroBeforeGroup || grp[0] === '0')) {
          intPart += '零';
        }
        intPart += gStr + bigUnit;
        needZeroBeforeGroup = false;
      });
      intPart += '元';
    }

    let decPart = '';
    if (jiao === 0 && fen === 0) {
      decPart = '整';
    } else if (jiao > 0 && fen === 0) {
      decPart = CN_DIGITS[jiao] + '角整';
    } else if (jiao === 0 && fen > 0) {
      decPart = (yuanBig > 0n ? '零' : '') + CN_DIGITS[fen] + '分';
    } else {
      decPart = CN_DIGITS[jiao] + '角' + CN_DIGITS[fen] + '分';
    }

    const prefix = negative ? '负' : '';
    const upper = prefix + intPart + decPart;
    const absFmt = (Number(yuanBig)).toLocaleString('zh-CN') + '.' + String(centsNum).padStart(2, '0');
    const formatted = (negative ? '-¥ ' : '¥ ') + absFmt;
    const contract = '人民币' + upper + '（' + (negative ? '-¥' : '¥') + absFmt + '）';
    return { upper, formatted, numeric: numericVal, contract };
  }

  // ==================== 2. ANNUAL COMPREHENSIVE TAX (7 BRACKETS) ====================
  const ANNUAL_BRACKETS = [
    [36000, 0.03, 0],
    [144000, 0.10, 2520],
    [300000, 0.20, 16920],
    [420000, 0.25, 31920],
    [660000, 0.30, 52920],
    [960000, 0.35, 85920],
    [Infinity, 0.45, 181920]
  ];

  function calcAnnualTax(taxable) {
    if (taxable <= 0) return { tax: 0, rate: 0, quick: 0 };
    for (const [cap, rate, quick] of ANNUAL_BRACKETS) {
      if (taxable <= cap) {
        return { tax: Math.max(0, taxable * rate - quick), rate, quick };
      }
    }
    return { tax: 0, rate: 0, quick: 0 };
  }

  // ==================== 3. LABOR REMUNERATION TAX (BIDIRECTIONAL) ====================
  function calcLaborFromGross(gross) {
    if (gross <= 800) {
      return { gross, deduction: gross, taxable: 0, rate: 0, quick: 0, tax: 0, net: gross };
    }
    const deduction = gross <= 4000 ? 800 : gross * 0.2;
    const taxable = Math.max(0, gross - deduction);
    let rate = 0.20;
    let quick = 0;
    if (taxable > 50000) { rate = 0.40; quick = 7000; }
    else if (taxable > 20000) { rate = 0.30; quick = 2000; }
    const tax = Math.max(0, taxable * rate - quick);
    return { gross, deduction, taxable, rate, quick, tax, net: gross - tax };
  }

  function calcLaborFromNet(net) {
    let gross = net;
    if (net <= 800) gross = net;
    else if (net <= 3360) gross = (net - 160) / 0.8;
    else if (net <= 21000) gross = net / 0.84;
    else if (net <= 49500) gross = (net - 2000) / 0.76;
    else gross = (net - 7000) / 0.68;
    return calcLaborFromGross(gross);
  }

  // ==================== 4. BONUS SEPARATE TAX + DEAD-ZONE CHECK ====================
  const BONUS_MONTHLY = [
    [3000, 0.03, 0],
    [12000, 0.10, 210],
    [25000, 0.20, 1410],
    [35000, 0.25, 2660],
    [55000, 0.30, 4410],
    [80000, 0.35, 7160],
    [Infinity, 0.45, 15160]
  ];

  const BONUS_DEAD_ZONES = [
    [36000, 38566.67],
    [144000, 160500.00],
    [300000, 318333.33],
    [420000, 447500.00],
    [660000, 706538.46],
    [960000, 1120000.00]
  ];

  function calcBonusSeparate(bonus) {
    if (bonus <= 0) return { tax: 0, rate: 0, quick: 0 };
    const avg = bonus / 12;
    for (const [cap, rate, quick] of BONUS_MONTHLY) {
      if (avg <= cap) {
        return { tax: Math.max(0, bonus * rate - quick), rate, quick };
      }
    }
    return { tax: 0, rate: 0, quick: 0 };
  }

  // ==================== HANDLERS ====================
  function renderBanner(text, tone) {
    const box = el('div', null, 'fin-alert ' + (tone === 'warn' ? 'is-warn' : 'is-good'));
    box.append(el('strong', tone === 'warn' ? '避坑预警：' : '最优建议：'), document.createTextNode(text));
    return box;
  }

  function runFinance(form) {
    const kind = form.dataset.finForm;
    const out = root.querySelector('[data-fin-out="' + kind + '"]');
    if (!out) return;
    const fd = new FormData(form);

    if (kind === 'vat') {
      const mode = String(fd.get('mode') || 'inc');
      const amount = Math.max(0, Number(fd.get('amount')) || 0);
      const ratePct = Math.max(0, Number(fd.get('rate')) || 0);
      const rate = ratePct / 100;
      const urbanPct = Math.max(0, Number(fd.get('urban')) || 0);
      const half = fd.get('half') === '1';

      const excl = mode === 'inc' ? amount / (1 + rate) : amount;
      const incl = mode === 'inc' ? amount : amount * (1 + rate);
      const vatTax = incl - excl;

      const discount = half ? 0.5 : 1;
      const urbanTax = urbanPct > 0 ? vatTax * (urbanPct / 100) * discount : 0;
      const eduTax = urbanPct > 0 ? vatTax * 0.03 * discount : 0;
      const localEduTax = urbanPct > 0 ? vatTax * 0.02 * discount : 0;
      const surcharge = urbanTax + eduTax + localEduTax;
      const totalTax = vatTax + surcharge;
      const upperInfo = rmbToUpper(incl.toFixed(2));

      const compareRates = [1, 3, 6, 9, 13];
      const compareRows = compareRates.map(r => {
        const rr = r / 100;
        const e = mode === 'inc' ? amount / (1 + rr) : amount;
        const i = mode === 'inc' ? amount : amount * (1 + rr);
        const t = i - e;
        const s = urbanPct > 0 ? t * ((urbanPct + 5) / 100) * discount : 0;
        return [r + '%', fmtCny(e), fmtCny(t), fmtCny(i), fmtCny(s)];
      });

      const kv = renderKv([
        ['不含税金额', fmtCny(excl)],
        ['增值税税额 (' + ratePct + '%)', fmtCny(vatTax)],
        ['价税合计', fmtCny(incl)],
        ['价税合计大写', upperInfo.upper || '—'],
        ['附加税费' + (urbanPct > 0 ? (half ? ' (减半)' : ' (全额)') : ''), fmtCny(surcharge) + (urbanPct > 0 ? `（城建 ${fmtMoney(urbanTax)} + 教附 ${fmtMoney(eduTax)} + 地教 ${fmtMoney(localEduTax)}）` : '')],
        ['综合税费 / 税负', `${fmtCny(totalTax)} · ${incl > 0 ? fmtPct((totalTax / incl) * 100) : '0.00%'}`]
      ]);

      out.replaceChildren(
        kv,
        renderTable(
          ['对比税率', '不含税金额', '增值税额', '价税合计', '附加税费'],
          compareRows
        )
      );
      return;
    }

    if (kind === 'labor') {
      const mode = String(fd.get('mode') || 'gross');
      const amount = Math.max(0, Number(fd.get('amount')) || 0);
      const res = mode === 'gross' ? calcLaborFromGross(amount) : calcLaborFromNet(amount);
      const effRate = res.gross > 0 ? (res.tax / res.gross) * 100 : 0;
      const netUpper = rmbToUpper(res.net.toFixed(2));
      const grossUpper = rmbToUpper(res.gross.toFixed(2));

      const kv = renderKv([
        ['税前劳务报酬', `${fmtCny(res.gross)}（${grossUpper.upper || '—'}）`],
        ['费用扣除额', fmtCny(res.deduction)],
        ['应纳税所得额', fmtCny(res.taxable)],
        ['预扣率 / 速算扣除', `${(res.rate * 100).toFixed(0)}% · 速算扣除 ${fmtCny(res.quick)}`],
        ['应预扣个税', `${fmtCny(res.tax)}（实际预扣税负 ${fmtPct(effRate)}）`],
        ['税后实得金额', `${fmtCny(res.net)}（${netUpper.upper || '—'}）`]
      ]);

      const bracketRows = [
        ['1 级', '不超过 20,000 元', '20%', '0', res.taxable > 0 && res.taxable <= 20000 ? '当前适用' : '—'],
        ['2 级', '超过 20,000 至 50,000 元', '30%', '2,000', res.taxable > 20000 && res.taxable <= 50000 ? '当前适用' : '—'],
        ['3 级', '超过 50,000 元的部分', '40%', '7,000', res.taxable > 50000 ? '当前适用' : '—']
      ];

      out.replaceChildren(
        kv,
        renderTable(['级数', '预扣预缴应纳税所得额', '预扣率', '速算扣除数（元）', '状态'], bracketRows)
      );
      return;
    }

    if (kind === 'rmb') {
      const raw = String(fd.get('amount') || '').trim();
      const res = rmbToUpper(raw);
      if (res.error) {
        out.replaceChildren(el('p', res.error, 'radar-error'));
        return;
      }

      const hero = el('div', null, 'wb-code fin-rmb-hero');
      hero.textContent = res.upper;

      const kv = renderKv([
        ['财务中文大写', res.upper],
        ['标准千分位格式', res.formatted],
        ['合同规范完整写法', res.contract]
      ]);

      const refRows = [
        ['数字对照', '0 零 · 1 壹 · 2 贰 · 3 叁 · 4 肆 · 5 伍 · 6 陆 · 7 柒 · 8 捌 · 9 玖'],
        ['数位对照', '十 拾 · 百 佰 · 千 仟 · 万 万 · 亿 亿'],
        ['角分规则', '元后无角分写“整”；有角无分写“角整”；有分无角元后补“零”']
      ];

      out.replaceChildren(hero, kv, renderTable(['票据规范项', '规则速查'], refRows));
      return;
    }

    if (kind === 'salary') {
      const gross = Math.max(0, Number(fd.get('gross')) || 0);
      const social = Math.max(0, Number(fd.get('social')) || 0);
      const ded = Math.max(0, Number(fd.get('deduction')) || 0);

      let prevCumTax = 0;
      let totalTax = 0;
      let totalNet = 0;
      const rows = [];

      for (let m = 1; m <= 12; m++) {
        const cumTaxable = Math.max(0, (gross - 5000 - social - ded) * m);
        const calc = calcAnnualTax(cumTaxable);
        const monthTax = Math.max(0, calc.tax - prevCumTax);
        prevCumTax = calc.tax;
        const monthNet = Math.max(0, gross - social - monthTax);
        totalTax += monthTax;
        totalNet += monthNet;
        rows.push([
          m + ' 月',
          fmtCny(cumTaxable),
          (calc.rate * 100).toFixed(0) + '%',
          fmtCny(monthTax),
          fmtCny(monthNet)
        ]);
      }

      const annualGross = gross * 12;
      const annualSocial = social * 12;
      const kv = renderKv([
        ['全年税前工资', fmtCny(annualGross)],
        ['全年五险一金', fmtCny(annualSocial)],
        ['全年累计个税', `${fmtCny(totalTax)}（综合税负 ${annualGross > 0 ? fmtPct((totalTax / annualGross) * 100) : '0.00%'}）`],
        ['全年实发到手', `${fmtCny(totalNet)}（月均 ${fmtCny(totalNet / 12)}）`]
      ]);

      out.replaceChildren(
        kv,
        renderTable(['月份', '累计应纳税所得额', '当月税率', '当月预扣个税', '当月实发到手'], rows)
      );
      return;
    }

    if (kind === 'bonus') {
      const bonus = Math.max(0, Number(fd.get('bonus')) || 0);
      const annualBase = Math.max(0, Number(fd.get('annualBase')) || 0);

      const sep = calcBonusSeparate(bonus);
      const sepNet = bonus - sep.tax;

      const baseOnly = calcAnnualTax(annualBase);
      const withBonus = calcAnnualTax(annualBase + bonus);
      const mergeTax = Math.max(0, withBonus.tax - baseOnly.tax);
      const mergeNet = bonus - mergeTax;

      const diff = Math.abs(sep.tax - mergeTax);
      const betterText = sep.tax < mergeTax
        ? `推荐使用「单独计税」，比并入综合所得少缴税 ${fmtCny(diff)}。`
        : sep.tax > mergeTax
          ? `推荐使用「并入综合所得计税」，比单独计税少缴税 ${fmtCny(diff)}。`
          : '两种计税方式应缴税额相同，任选其一即可。';

      const nodes = [renderBanner(betterText, 'good')];

      const hitZone = BONUS_DEAD_ZONES.find(([lo, hi]) => bonus > lo && bonus <= hi);
      if (hitZone) {
        const cliff = hitZone[0];
        const cliffSep = calcBonusSeparate(cliff);
        const cliffNet = cliff - cliffSep.tax;
        const loss = cliffNet - sepNet;
        if (loss > 0.01) {
          nodes.push(renderBanner(
            `当前年终奖 ${fmtCny(bonus)} 落在单独计税盲区（${fmtMoney(cliff)}–${fmtMoney(hitZone[1])} 元）：若改发 ${fmtCny(cliff)}，税后反而多拿 ${fmtCny(loss)}（少交税 ${fmtCny(sep.tax - cliffSep.tax)}）！`,
            'warn'
          ));
        }
      }

      const kv = renderKv([
        ['单独计税 · 个税', `${fmtCny(sep.tax)}（税率 ${(sep.rate * 100).toFixed(0)}%，速算扣除 ${fmtMoney(sep.quick)}）`],
        ['单独计税 · 实得', fmtCny(sepNet)],
        ['合并计税 · 增税', `${fmtCny(mergeTax)}（边际税率 ${(withBonus.rate * 100).toFixed(0)}%）`],
        ['合并计税 · 实得', fmtCny(mergeNet)]
      ]);

      const zoneRows = BONUS_DEAD_ZONES.map(([lo, hi], idx) => [
        '盲区 ' + (idx + 1),
        `${fmtMoney(lo + 0.01)} ~ ${fmtMoney(hi)} 元`,
        `临界最优值 ${fmtCny(lo)}`
      ]);

      nodes.push(kv, renderTable(['区间', '年终奖单独计税无效盲区', '避坑建议'], zoneRows));
      out.replaceChildren(...nodes);
      return;
    }

    if (kind === 'loan') {
      const principalWan = Math.max(0.1, Number(fd.get('principal')) || 0);
      const principal = principalWan * 10000;
      const years = Math.max(1, Math.min(40, Math.round(Number(fd.get('years')) || 30)));
      const n = years * 12;
      const annualRate = Math.max(0, Number(fd.get('rate')) || 0) / 100;
      const r = annualRate / 12;

      // Equal installment (等额本息)
      const emi = r === 0 ? principal / n : principal * r * Math.pow(1 + r, n) / (Math.pow(1 + r, n) - 1);
      const emiTotal = emi * n;
      const emiInterest = emiTotal - principal;

      // Equal principal (等额本金)
      const epPrincipal = principal / n;
      const epFirst = epPrincipal + principal * r;
      const epLast = epPrincipal + epPrincipal * r;
      const epDrop = epPrincipal * r;
      const epInterest = (n + 1) * principal * r / 2;
      const epTotal = principal + epInterest;

      const saveInterest = emiInterest - epInterest;

      const kv = renderKv([
        ['等额本息 · 月供', `${fmtCny(emi)}（共 ${n} 期）`],
        ['等额本息 · 利息', `${fmtCny(emiInterest)}（还款总额 ${fmtCny(emiTotal)}）`],
        ['等额本金 · 月供', `${fmtCny(epFirst)} → ${fmtCny(epLast)}（每月递减 ${fmtCny(epDrop)}）`],
        ['等额本金 · 利息', `${fmtCny(epInterest)} · 比等额本息省 ${fmtCny(saveInterest)}`]
      ]);

      const rows = [];
      let remEmi = principal;
      for (let m = 1; m <= Math.min(12, n); m++) {
        const emiInt = remEmi * r;
        const emiPrin = emi - emiInt;
        remEmi = Math.max(0, remEmi - emiPrin);
        const epInt = (principal - (m - 1) * epPrincipal) * r;
        const epPay = epPrincipal + epInt;
        rows.push([
          '第 ' + m + ' 期',
          fmtCny(emi),
          `${fmtMoney(emiPrin)} / ${fmtMoney(emiInt)}`,
          fmtCny(epPay),
          `${fmtMoney(epPrincipal)} / ${fmtMoney(epInt)}`
        ]);
      }

      out.replaceChildren(
        kv,
        renderTable(['期数', '等额本息月供', '本息拆解（本/息）', '等额本金月供', '本金拆解（本/息）'], rows)
      );
      return;
    }

    if (kind === 'compound') {
      const initial = Math.max(0, Number(fd.get('initial')) || 0);
      const monthly = Math.max(0, Number(fd.get('monthly')) || 0);
      const ratePct = Math.max(0, Number(fd.get('rate')) || 0);
      const years = Math.max(1, Math.min(50, Math.round(Number(fd.get('years')) || 10)));
      const r = ratePct / 100 / 12;

      let balance = initial;
      let principal = initial;
      const rows = [];

      for (let y = 1; y <= years; y++) {
        for (let m = 1; m <= 12; m++) {
          balance = balance * (1 + r) + monthly;
          principal += monthly;
        }
        const gain = balance - principal;
        rows.push([
          '第 ' + y + ' 年',
          fmtCny(principal),
          fmtCny(gain),
          fmtCny(balance),
          principal > 0 ? fmtPct((gain / principal) * 100) : '0.00%'
        ]);
      }

      const totalGain = balance - principal;
      const roi = principal > 0 ? (totalGain / principal) * 100 : 0;
      const doubleYears = ratePct > 0 ? (72 / ratePct).toFixed(1) + ' 年' : '—';

      const kv = renderKv([
        ['期末总资产', fmtCny(balance)],
        ['累计投入本金', fmtCny(principal)],
        ['复利收益 / 收益率', `${fmtCny(totalGain)} · ${fmtPct(roi)}`],
        ['72 法则翻倍年限', `${doubleYears}（按年化 ${ratePct}% 估算）`]
      ]);

      out.replaceChildren(
        kv,
        renderTable(['年份', '累计投入本金', '累计复利收益', '年末总资产', '累计收益率'], rows)
      );
    }
  }

  // Bind forms + instant recalc on input/change
  root.querySelectorAll('[data-fin-form]').forEach(form => {
    form.addEventListener('submit', e => {
      e.preventDefault();
      runFinance(form);
    });
    form.addEventListener('input', () => runFinance(form));
    form.addEventListener('change', () => runFinance(form));
    runFinance(form);
  });

  // Bind preset shortcut buttons
  root.addEventListener('click', e => {
    const vatBtn = e.target.closest('[data-fin-vat-rate]');
    if (vatBtn) {
      const form = root.querySelector('[data-fin-form="vat"]');
      if (form) {
        form.elements.rate.value = vatBtn.dataset.finVatRate;
        runFinance(form);
      }
      return;
    }
    const laborBtn = e.target.closest('[data-fin-labor-amt]');
    if (laborBtn) {
      const form = root.querySelector('[data-fin-form="labor"]');
      if (form) {
        form.elements.amount.value = laborBtn.dataset.finLaborAmt;
        runFinance(form);
      }
      return;
    }
    const rmbBtn = e.target.closest('[data-fin-rmb-amt]');
    if (rmbBtn) {
      const form = root.querySelector('[data-fin-form="rmb"]');
      if (form) {
        form.elements.amount.value = rmbBtn.dataset.finRmbAmt;
        runFinance(form);
      }
      return;
    }
    const salBtn = e.target.closest('[data-fin-salary-preset]');
    if (salBtn) {
      const form = root.querySelector('[data-fin-form="salary"]');
      if (form) {
        const [g, s, d] = salBtn.dataset.finSalaryPreset.split(':');
        form.elements.gross.value = g;
        form.elements.social.value = s;
        form.elements.deduction.value = d;
        runFinance(form);
      }
      return;
    }
    const bonusBtn = e.target.closest('[data-fin-bonus-amt]');
    if (bonusBtn) {
      const form = root.querySelector('[data-fin-form="bonus"]');
      if (form) {
        form.elements.bonus.value = bonusBtn.dataset.finBonusAmt;
        runFinance(form);
      }
      return;
    }
    const loanBtn = e.target.closest('[data-fin-loan-rate]');
    if (loanBtn) {
      const form = root.querySelector('[data-fin-form="loan"]');
      if (form) {
        form.elements.rate.value = loanBtn.dataset.finLoanRate;
        runFinance(form);
      }
      return;
    }
    const compBtn = e.target.closest('[data-fin-comp-rate]');
    if (compBtn) {
      const form = root.querySelector('[data-fin-form="compound"]');
      if (form) {
        form.elements.rate.value = compBtn.dataset.finCompRate;
        runFinance(form);
      }
    }
  });
})();
