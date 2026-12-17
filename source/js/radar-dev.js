(() => {
  'use strict';
  const wb = window.DosbatWB;
  if (!wb || wb.section !== 'dev') return;
  const { root, section, csvStore, copyStore, dlStore, el, renderTable, renderKv, downloadText, toCsv, copyText, cleanHost, cleanUrl, fetchJson, queryDoh } = wb;

  // ==================== DEV WORKBENCH ====================
  if (section === 'dev') {
    const encIn = document.querySelector('#dev-encode-in');
    const encOut = document.querySelector('#dev-encode-out');
    const encMode = document.querySelector('#dev-encode-mode');
    const encStatus = document.querySelector('#dev-encode-status');
    const bytesToBase64 = bytes => btoa(Array.from(bytes, b => String.fromCharCode(b)).join(''));
    const base64ToBytes = b64 => Uint8Array.from(atob(b64.trim()), c => c.charCodeAt(0));

    function runEncode(encode) {
      try {
        const mode = encMode.value;
        const src = encIn.value;
        let out = '';
        if (mode === 'base64') {
          out = encode
            ? bytesToBase64(new TextEncoder().encode(src))
            : new TextDecoder().decode(base64ToBytes(src));
        } else if (mode === 'url') {
          out = encode ? encodeURIComponent(src) : decodeURIComponent(src);
        } else if (mode === 'unicode') {
          out = encode
            ? [...src].map(ch => ch.codePointAt(0) > 127 ? '\\u' + ch.codePointAt(0).toString(16).padStart(4, '0') : ch).join('')
            : src.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
        } else if (mode === 'html') {
          if (encode) {
            out = src.replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
          } else {
            const d = document.createElement('textarea');
            d.innerHTML = src;
            out = d.value;
          }
        } else if (mode === 'hex') {
          if (encode) {
            out = Array.from(new TextEncoder().encode(src), b => b.toString(16).padStart(2, '0')).join(' ');
          } else {
            const clean = src.replace(/[^0-9a-fA-F]/g, '');
            const arr = new Uint8Array(clean.length / 2);
            for (let i = 0; i < arr.length; i++) arr[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
            out = new TextDecoder().decode(arr);
          }
        }
        encOut.value = out;
        encStatus.textContent = (encode ? '编码' : '解码') + '完成 · 共 ' + out.length + ' 字符。';
      } catch (e) {
        encStatus.textContent = '转换失败：' + e.message;
      }
    }
    document.querySelector('#dev-encode-run')?.addEventListener('click', () => runEncode(true));
    document.querySelector('#dev-decode-run')?.addEventListener('click', () => runEncode(false));
    document.querySelector('#dev-encode-swap')?.addEventListener('click', () => {
      const tmp = encIn.value; encIn.value = encOut.value; encOut.value = tmp;
    });
    document.querySelector('#dev-encode-copy')?.addEventListener('click', e => copyText(encOut.value, e.currentTarget));

    // Formatter & Minifier
    const fmtIn = document.querySelector('#dev-fmt-in');
    const fmtOut = document.querySelector('#dev-fmt-out');
    const fmtLang = document.querySelector('#dev-fmt-lang');
    const fmtStatus = document.querySelector('#dev-fmt-status');
    function runFmt(minify) {
      try {
        const lang = fmtLang.value;
        const src = fmtIn.value;
        let out = '';
        if (lang === 'json') {
          out = JSON.stringify(JSON.parse(src), null, minify ? 0 : 2);
        } else if (lang === 'css') {
          out = minify
            ? src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s*([{:;,}])\s*/g, '$1').replace(/\s+/g, ' ').trim()
            : src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s*\{\s*/g, ' {\n  ').replace(/;\s*/g, ';\n  ').replace(/\s*\}\s*/g, '\n}\n').replace(/  \n\}/g, '}').trim();
        } else if (lang === 'html') {
          out = minify
            ? src.replace(/<!--[\s\S]*?-->/g, '').replace(/>\s+</g, '><').replace(/\s+/g, ' ').trim()
            : src.replace(/>\s*</g, '>\n<').trim();
        } else {
          out = minify
            ? src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s+/g, ' ').trim()
            : src.replace(/;\s*/g, ';\n').replace(/\{\s*/g, ' {\n  ').replace(/\s*\}/g, '\n}\n').trim();
        }
        fmtOut.value = out;
        fmtStatus.textContent = (minify ? '压缩' : '格式化') + '成功 · ' + src.length + ' → ' + out.length + ' 字符。';
      } catch (e) {
        fmtStatus.textContent = '解析错误：' + e.message;
      }
    }
    document.querySelector('#dev-fmt-pretty')?.addEventListener('click', () => runFmt(false));
    document.querySelector('#dev-fmt-minify')?.addEventListener('click', () => runFmt(true));
    document.querySelector('#dev-fmt-copy')?.addEventListener('click', e => copyText(fmtOut.value, e.currentTarget));

    // Timestamp
    const tsNow = document.querySelector('#dev-ts-now');
    const tsBj = document.querySelector('#dev-ts-bj');
    const tsPause = document.querySelector('#dev-ts-pause');
    const tsInput = document.querySelector('#dev-ts-input');
    const dateInput = document.querySelector('#dev-date-input');
    const tsDateOut = document.querySelector('#dev-ts-date-out');
    const dateTsOut = document.querySelector('#dev-date-ts-out');
    const bjFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    let paused = false;
    function tick() {
      if (paused || !tsNow) return;
      const now = new Date();
      tsNow.textContent = String(Math.floor(now.getTime() / 1000));
      tsBj.textContent = bjFmt.format(now);
    }
    if (tsInput && !tsInput.value) tsInput.value = String(Math.floor(Date.now() / 1000));
    if (dateInput && !dateInput.value) dateInput.value = bjFmt.format(new Date());
    tick();
    setInterval(tick, 1000);
    tsPause?.addEventListener('click', () => {
      paused = !paused;
      tsPause.textContent = paused ? '继续' : '暂停';
    });
    document.querySelector('#dev-ts-copy-now')?.addEventListener('click', e => copyText(tsNow.textContent, e.currentTarget));
    document.querySelector('#dev-ts-to-date')?.addEventListener('click', () => {
      const raw = Number(tsInput.value.trim());
      if (!Number.isFinite(raw)) { tsDateOut.textContent = '请输入合法数字时间戳'; return; }
      const ms = Math.abs(raw) < 1e11 ? raw * 1000 : raw;
      const d = new Date(ms);
      tsDateOut.replaceChildren(renderKv([
        ['北京时间 (UTC+8)', bjFmt.format(d)],
        ['UTC / ISO 8601', d.toISOString()],
        ['本地时间', d.toLocaleString('zh-CN')]
      ]));
    });
    document.querySelector('#dev-date-to-ts')?.addEventListener('click', () => {
      const raw = dateInput.value.trim();
      const parsed = Date.parse(raw.includes('T') || /Z|[+-]\d\d/.test(raw) ? raw : raw.replace(' ', 'T') + '+08:00');
      if (!Number.isFinite(parsed)) { dateTsOut.textContent = '无法解析该日期格式'; return; }
      dateTsOut.replaceChildren(renderKv([
        ['秒级时间戳 (10 位)', Math.floor(parsed / 1000)],
        ['毫秒时间戳 (13 位)', parsed],
        ['ISO 8601', new Date(parsed).toISOString()]
      ]));
    });

    // Crypto
    const cAlg = document.querySelector('#dev-crypto-alg');
    const cKey = document.querySelector('#dev-crypto-key');
    const cIn = document.querySelector('#dev-crypto-in');
    const cOut = document.querySelector('#dev-crypto-out');
    const cStatus = document.querySelector('#dev-crypto-status');
    const toHex = buf => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
    async function deriveAesKey(pass, salt) {
      const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
      return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    }
    document.querySelector('#dev-crypto-enc')?.addEventListener('click', async () => {
      try {
        const alg = cAlg.value;
        const data = new TextEncoder().encode(cIn.value);
        if (alg === 'sha-256' || alg === 'sha-512') {
          const hash = await crypto.subtle.digest(alg.toUpperCase(), data);
          cOut.value = toHex(hash);
          cStatus.textContent = alg.toUpperCase() + ' 计算完成。';
        } else if (alg === 'hmac-sha256') {
          if (!cKey.value) throw Error('请输入 HMAC 密钥');
          const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(cKey.value), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
          const sig = await crypto.subtle.sign('HMAC', key, data);
          cOut.value = toHex(sig);
          cStatus.textContent = 'HMAC-SHA256 签名完成。';
        } else {
          if (!cKey.value) throw Error('请输入加密密钥');
          const salt = crypto.getRandomValues(new Uint8Array(16));
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const key = await deriveAesKey(cKey.value, salt);
          const enc = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data));
          const packed = new Uint8Array(salt.length + iv.length + enc.length);
          packed.set(salt, 0); packed.set(iv, 16); packed.set(enc, 28);
          cOut.value = bytesToBase64(packed);
          cStatus.textContent = 'AES-256-GCM 加密完成（含随机 Salt + IV）。';
        }
      } catch (e) { cStatus.textContent = '失败：' + e.message; }
    });
    document.querySelector('#dev-crypto-dec')?.addEventListener('click', async () => {
      try {
        if (cAlg.value !== 'aes-gcm') throw Error('仅 AES-256-GCM 支持解密');
        if (!cKey.value) throw Error('请输入解密密钥');
        const packed = base64ToBytes(cIn.value);
        const salt = packed.slice(0, 16), iv = packed.slice(16, 28), cipher = packed.slice(28);
        const key = await deriveAesKey(cKey.value, salt);
        const dec = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
        cOut.value = new TextDecoder().decode(dec);
        cStatus.textContent = 'AES-256-GCM 解密成功。';
      } catch (e) { cStatus.textContent = '解密失败：请核对密钥或密文格式。'; }
    });
    document.querySelector('#dev-crypto-copy')?.addEventListener('click', e => copyText(cOut.value, e.currentTarget));

    // Password Generator
    const pwdLen = document.querySelector('#dev-pwd-len');
    const pwdLenVal = document.querySelector('#dev-pwd-len-val');
    const pwdCount = document.querySelector('#dev-pwd-count');
    const pwdList = document.querySelector('#dev-pwd-list');
    const pwdStrength = document.querySelector('#dev-pwd-strength');
    let latestPasswords = [];
    function generatePasswords() {
      if (!pwdList) return;
      const len = Math.max(8, Math.min(64, Number(pwdLen?.value || 16)));
      const cnt = Math.max(1, Math.min(20, Number(pwdCount?.value || 5)));
      if (pwdLenVal) pwdLenVal.textContent = String(len);
      const excludeAmbig = document.querySelector('#dev-pwd-ambig')?.checked;
      const strip = s => excludeAmbig ? s.replace(/[0O1lI]/g, '') : s;
      const sets = [];
      if (document.querySelector('#dev-pwd-upper')?.checked) sets.push(strip('ABCDEFGHIJKLMNOPQRSTUVWXYZ'));
      if (document.querySelector('#dev-pwd-lower')?.checked) sets.push(strip('abcdefghijklmnopqrstuvwxyz'));
      if (document.querySelector('#dev-pwd-num')?.checked) sets.push(strip('0123456789'));
      if (document.querySelector('#dev-pwd-sym')?.checked) sets.push('!@#$%^&*()-_=+[]{}');
      if (!sets.length) {
        pwdList.replaceChildren(el('p', '请至少勾选一种字符集。', 'radar-message'));
        return;
      }
      const pool = sets.join('');
      const randIndex = max => {
        const buf = new Uint32Array(1);
        const limit = Math.floor(0xffffffff / max) * max;
        let x;
        do { crypto.getRandomValues(buf); x = buf[0]; } while (x >= limit);
        return x % max;
      };
      latestPasswords = [];
      for (let i = 0; i < cnt; i++) {
        const chars = sets.map(s => s[randIndex(s.length)]);
        while (chars.length < len) chars.push(pool[randIndex(pool.length)]);
        for (let j = chars.length - 1; j > 0; j--) {
          const k = randIndex(j + 1);
          [chars[j], chars[k]] = [chars[k], chars[j]];
        }
        latestPasswords.push(chars.join(''));
      }
      const entropy = Math.round(len * Math.log2(pool.length));
      const level = entropy >= 90 ? '极强' : entropy >= 65 ? '强' : entropy >= 45 ? '中等' : '偏弱';
      if (pwdStrength) pwdStrength.textContent = '熵值约 ' + entropy + ' bits · 强度：' + level;
      pwdList.replaceChildren(...latestPasswords.map(pw => {
        const row = el('div', null, 'wb-pwd-row');
        row.append(el('code', pw, 'mono'));
        const btn = el('button', '复制', 'radar-action');
        btn.type = 'button';
        btn.addEventListener('click', () => copyText(pw, btn));
        row.append(btn);
        return row;
      }));
    }
    ['dev-pwd-len', 'dev-pwd-count', 'dev-pwd-upper', 'dev-pwd-lower', 'dev-pwd-num', 'dev-pwd-sym', 'dev-pwd-ambig']
      .forEach(id => document.querySelector('#' + id)?.addEventListener('input', generatePasswords));
    document.querySelector('#dev-pwd-gen')?.addEventListener('click', generatePasswords);
    document.querySelector('#dev-pwd-copy-all')?.addEventListener('click', e => copyText(latestPasswords.join('\n'), e.currentTarget));
    generatePasswords();

    // Sensitive / Prohibited Words Checker
    const sensDict = [
      { cat: '极限绝对词', words: ['国家级', '世界级', '最高级', '最佳', '最大', '第一', '全网第一', '唯一', '首个', '首选', '顶级', '顶尖', '极致', '绝对', '永久', '万能', '100%', '零故障', '零风险', '史无前例', '前无古人', '绝无仅有', '全网最低', '最低价', '最便宜', '王牌', '领袖', '冠军', '销量第一', '终极', '极品'] },
      { cat: '虚假权威背书', words: ['国家免检', '特供', '专供', '机关专供', '领导人推荐', '国家认证', '国家级认证', '免检产品', '权威认证', '官方指定'] },
      { cat: '医疗功效宣称', words: ['根治', '包治百病', '药到病除', '立竿见影', '无效退款', '彻底治愈', '防癌', '抗癌', '神效', '奇效', '祖传秘方', '无副作用', '安全无毒'] },
      { cat: '金融保本承诺', words: ['稳赚不赔', '保本保息', '零风险高收益', '躺赚', '日入过万', '翻倍收益', '内部消息', '稳赚', '高额回报'] },
      { cat: '诱导紧迫营销', words: ['错过再无', '最后一天', '仅限今天', '限时秒杀', '抢疯了', '不买后悔', '转发有礼', '点击就送', '免费领', '买一送一'] }
    ];
    const sensIn = document.querySelector('#dev-sens-in');
    const sensCustom = document.querySelector('#dev-sens-custom');
    const sensSummary = document.querySelector('#dev-sens-summary');
    const sensPreview = document.querySelector('#dev-sens-preview');
    const sensList = document.querySelector('#dev-sens-list');
    function runSensitiveCheck() {
      if (!sensIn || !sensPreview) return;
      const text = sensIn.value || '';
      const customWords = (sensCustom?.value || '').split(/[,，\n]+/).map(s => s.trim()).filter(Boolean);
      const catalog = customWords.length ? [...sensDict, { cat: '自定义词库', words: customWords }] : sensDict;
      const wordToCat = new Map();
      for (const group of catalog) {
        for (const w of group.words) wordToCat.set(w, group.cat);
      }
      const allWords = [...wordToCat.keys()].sort((a, b) => b.length - a.length);
      const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const hits = new Map();
      sensPreview.replaceChildren();
      if (!text.trim()) {
        sensSummary.textContent = '请输入待检测文案。';
        sensList.replaceChildren();
        return;
      }
      const re = new RegExp(allWords.map(escapeRe).join('|'), 'gi');
      let last = 0;
      let totalHits = 0;
      for (const m of text.matchAll(re)) {
        if (m.index > last) sensPreview.append(document.createTextNode(text.slice(last, m.index)));
        const matchedText = m[0];
        const canonical = allWords.find(w => w.toLowerCase() === matchedText.toLowerCase()) || matchedText;
        const cat = wordToCat.get(canonical) || '风险词';
        const mark = el('mark', matchedText, 'wb-sens-mark');
        mark.title = cat;
        sensPreview.append(mark);
        const entry = hits.get(canonical) || { word: canonical, cat, count: 0 };
        entry.count++;
        hits.set(canonical, entry);
        totalHits++;
        last = m.index + matchedText.length;
      }
      if (last < text.length) sensPreview.append(document.createTextNode(text.slice(last)));
      sensSummary.textContent = totalHits
        ? '共检出 ' + totalHits + ' 处风险词（涉及 ' + hits.size + ' 个词条），建议替换为客观描述或补充权威依据。'
        : '未检出内置词库中的常见违禁词。';
      sensList.replaceChildren(...[...hits.values()].map(h => el('span', h.word + ' · ' + h.cat + ' ×' + h.count, 'wb-sens-pill')));
    }
    document.querySelector('#dev-sens-run')?.addEventListener('click', runSensitiveCheck);
    document.querySelector('#dev-sens-clear')?.addEventListener('click', () => {
      sensIn.value = '';
      runSensitiveCheck();
    });
    runSensitiveCheck();

    // JWT Decoder
    const jwtIn = document.querySelector('#dev-jwt-in');
    const jwtHeader = document.querySelector('#dev-jwt-header');
    const jwtPayload = document.querySelector('#dev-jwt-payload');
    const jwtMeta = document.querySelector('#dev-jwt-meta');
    const jwtStatus = document.querySelector('#dev-jwt-status');
    const b64UrlDecode = str => {
      const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - str.length % 4) % 4);
      return new TextDecoder().decode(base64ToBytes(padded));
    };
    function runJwtDecode() {
      if (!jwtIn) return;
      const raw = jwtIn.value.trim();
      if (!raw) {
        jwtHeader.textContent = '—';
        jwtPayload.textContent = '—';
        jwtMeta.replaceChildren();
        jwtStatus.textContent = '请粘贴三段式 JWT 令牌。';
        return;
      }
      try {
        const parts = raw.split('.');
        if (parts.length < 2) throw Error('格式无效，至少应包含 Header.Payload 两段');
        const h = JSON.parse(b64UrlDecode(parts[0]));
        const p = JSON.parse(b64UrlDecode(parts[1]));
        jwtHeader.textContent = JSON.stringify(h, null, 2);
        jwtPayload.textContent = JSON.stringify(p, null, 2);
        const fmtSec = sec => Number.isFinite(sec) ? bjFmt.format(new Date(sec * 1000)) + ' (' + sec + ')' : null;
        const pairs = [];
        if (h.alg) pairs.push(['签名算法 (alg)', h.alg]);
        if (p.iss) pairs.push(['签发者 (iss)', p.iss]);
        if (p.sub) pairs.push(['主体 (sub)', p.sub]);
        if (p.iat) pairs.push(['签发时间 (iat)', fmtSec(p.iat)]);
        if (p.exp) {
          const expired = p.exp * 1000 < Date.now();
          pairs.push(['过期时间 (exp)', fmtSec(p.exp) + (expired ? ' · 已过期' : ' · 有效')]);
        }
        jwtMeta.replaceChildren(pairs.length ? renderKv(pairs) : el('p', 'Payload 中无标准时间声明。', 'radar-note'));
        jwtStatus.textContent = 'JWT 解析成功（仅本地解码，不验证服务端签名密钥）。';
      } catch (e) {
        jwtStatus.textContent = '解析失败：' + e.message;
      }
    }
    document.querySelector('#dev-jwt-run')?.addEventListener('click', runJwtDecode);
    document.querySelector('#dev-jwt-sample')?.addEventListener('click', () => {
      const encUrl = obj => bytesToBase64(new TextEncoder().encode(JSON.stringify(obj))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const nowSec = Math.floor(Date.now() / 1000);
      jwtIn.value = encUrl({ alg: 'HS256', typ: 'JWT' }) + '.' + encUrl({ sub: 'dosbat-admin', role: 'ops', iat: nowSec, exp: nowSec + 3600 }) + '.demo_signature';
      runJwtDecode();
    });

    // FX Real-Time Exchange Rate (open.er-api.com)
    let fxRates = null;
    let fxUpdated = '';
    const fxAmount = document.querySelector('#dev-fx-amount');
    const fxFrom = document.querySelector('#dev-fx-from');
    const fxTo = document.querySelector('#dev-fx-to');
    const fxResult = document.querySelector('#dev-fx-result');
    const fxTable = document.querySelector('#dev-fx-table');
    async function loadFx() {
      if (!fxResult) return;
      try {
        if (!fxRates) {
          const d = await fetchJson('https://open.er-api.com/v6/latest/USD');
          fxRates = d.rates;
          fxUpdated = (d.time_last_update_utc || '').slice(0, 22);
        }
        const amt = Number(fxAmount.value || 0);
        const f = fxFrom.value, t = fxTo.value;
        const unitRate = fxRates[t] / fxRates[f];
        const converted = amt * unitRate;
        fxResult.textContent = amt.toLocaleString('zh-CN') + ' ' + f + ' = ' + converted.toLocaleString('zh-CN', { maximumFractionDigits: 4 }) + ' ' + t + '（1 ' + f + ' ≈ ' + unitRate.toFixed(4) + ' ' + t + '）';
        const major = ['CNY', 'USD', 'EUR', 'JPY', 'HKD', 'GBP', 'SGD', 'KRW', 'TWD', 'AUD'];
        fxTable.replaceChildren(
          el('p', '汇率基准时间：' + (fxUpdated || '最新') + '（实时参考价）', 'radar-note'),
          renderTable(['目标币种', '1 ' + f + ' 折合', amt + ' ' + f + ' 折合'], major.filter(c => c !== f).map(c => {
            const r = fxRates[c] / fxRates[f];
            return [c, r.toFixed(4), (amt * r).toLocaleString('zh-CN', { maximumFractionDigits: 2 })];
          }))
        );
      } catch (e) {
        fxResult.textContent = '实时汇率暂不可用：' + e.message;
      }
    }
    document.querySelector('#dev-fx-run')?.addEventListener('click', loadFx);
    [fxAmount, fxFrom, fxTo].forEach(n => n?.addEventListener('change', loadFx));
    document.querySelector('#dev-fx-swap')?.addEventListener('click', () => {
      const tmp = fxFrom.value; fxFrom.value = fxTo.value; fxTo.value = tmp; loadFx();
    });
    loadFx();

    // Multi-Language Translation (MyMemory Free API)
    const trFrom = document.querySelector('#dev-tr-from');
    const trTo = document.querySelector('#dev-tr-to');
    const trIn = document.querySelector('#dev-tr-in');
    const trOut = document.querySelector('#dev-tr-out');
    const trStatus = document.querySelector('#dev-tr-status');
    document.querySelector('#dev-tr-swap')?.addEventListener('click', () => {
      const f = trFrom.value, t = trTo.value;
      if ([...trFrom.options].some(o => o.value === t) && [...trTo.options].some(o => o.value === f)) {
        trFrom.value = t; trTo.value = f;
        const txt = trIn.value; trIn.value = trOut.value; trOut.value = txt;
      }
    });
    document.querySelector('#dev-tr-run')?.addEventListener('click', async () => {
      const text = (trIn?.value || '').trim();
      if (!text) return;
      trStatus.textContent = '正在调用 MyMemory 翻译 API…';
      try {
        const chunks = text.match(/[\s\S]{1,450}/g) || [text];
        const outParts = [];
        for (const chunk of chunks.slice(0, 4)) {
          const d = await fetchJson('https://api.mymemory.translated.net/get?q=' + encodeURIComponent(chunk) + '&langpair=' + encodeURIComponent(trFrom.value + '|' + trTo.value));
          outParts.push(d.responseData?.translatedText || '');
        }
        trOut.value = outParts.join('\n');
        trStatus.textContent = '翻译完成（' + trFrom.value + ' → ' + trTo.value + '）。';
      } catch (e) {
        trStatus.textContent = '翻译失败：' + e.message;
        const retry=document.createElement('button');
        retry.type='button';
        retry.className='radar-action';
        retry.textContent='重新尝试';
        retry.onclick=()=>document.getElementById('dev-tr-run').click();
        trStatus.append(retry);
      }
    });
    document.querySelector('#dev-tr-copy')?.addEventListener('click', e => copyText(trOut.value, e.currentTarget));

    // Chinese Holidays & Workday Calculator (Timor + Nager.Date Free APIs)
    const holYear = document.querySelector('#dev-hol-year');
    const holStatus = document.querySelector('#dev-hol-status');
    const holList = document.querySelector('#dev-hol-list');
    const holStart = document.querySelector('#dev-hol-start');
    const holEnd = document.querySelector('#dev-hol-end');
    const holCalcOut = document.querySelector('#dev-hol-calc-out');
    const holCache = new Map();
    async function fetchYearHolidays(year) {
      if (holCache.has(year)) return holCache.get(year);
      let map = new Map();
      let source = '';
      try {
        const d = await fetchJson('https://timor.tech/api/holiday/year/' + encodeURIComponent(year));
        if (d.code === 0 && d.holiday) {
          for (const item of Object.values(d.holiday)) {
            map.set(item.date, { date: item.date, name: item.name, holiday: Boolean(item.holiday) });
          }
          source = 'Timor 节假日 API（含调休补班）';
        }
      } catch {}
      if (!map.size) {
        const arr = await fetchJson('https://date.nager.at/api/v3/PublicHolidays/' + encodeURIComponent(year) + '/CN');
        for (const item of arr) {
          map.set(item.date, { date: item.date, name: item.localName || item.name, holiday: true });
        }
        source = 'Nager.Date 公共节假日 API';
      }
      const entry = { map, source };
      holCache.set(year, entry);
      return entry;
    }
    async function renderHolidays() {
      if (!holYear || !holList) return;
      const year = holYear.value;
      holStatus.textContent = '正在读取 ' + year + ' 年节假日安排…';
      try {
        const { map, source } = await fetchYearHolidays(year);
        const rows = [...map.values()].sort((a, b) => a.date.localeCompare(b.date))
          .map(item => [item.date, item.name, item.holiday ? '法定休假' : '调休补班']);
        holStatus.textContent = year + ' 年共 ' + rows.length + ' 条节假/调休记录 · 来源：' + source;
        holList.replaceChildren(renderTable(['日期', '节日名称', '类型'], rows));
      } catch (e) {
        holStatus.textContent = '读取失败：' + e.message;
      }
    }
    async function calcWorkdays() {
      if (!holStart || !holEnd || !holCalcOut) return;
      const s = Date.parse(holStart.value + 'T00:00:00Z');
      const e = Date.parse(holEnd.value + 'T00:00:00Z');
      if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) {
        holCalcOut.replaceChildren(el('p', '请选择合法的起止日期（结束日期需不早于开始日期）。', 'radar-message'));
        return;
      }
      const y1 = new Date(s).getUTCFullYear(), y2 = new Date(e).getUTCFullYear();
      const merged = new Map();
      for (let y = y1; y <= Math.min(y2, y1 + 3); y++) {
        try {
          const { map } = await fetchYearHolidays(String(y));
          for (const [k, v] of map) merged.set(k, v);
        } catch {}
      }
      let total = 0, workdays = 0, weekends = 0, holidays = 0, makeups = 0;
      for (let t = s; t <= e; t += 86400000) {
        total++;
        const dt = new Date(t);
        const iso = dt.toISOString().slice(0, 10);
        const dow = dt.getUTCDay();
        const rec = merged.get(iso);
        if (rec) {
          if (rec.holiday) holidays++;
          else { workdays++; makeups++; }
        } else if (dow === 0 || dow === 6) {
          weekends++;
        } else {
          workdays++;
        }
      }
      holCalcOut.replaceChildren(renderKv([
        ['统计区间', holStart.value + ' 至 ' + holEnd.value],
        ['自然日总计', total + ' 天'],
        ['实际工作日', workdays + ' 天（含调休补班 ' + makeups + ' 天）'],
        ['休息日总计', (weekends + holidays) + ' 天（常规周末 ' + weekends + ' 天 + 法定节假日 ' + holidays + ' 天）']
      ]));
    }
    document.querySelector('#dev-hol-load')?.addEventListener('click', renderHolidays);
    holYear?.addEventListener('change', renderHolidays);
    document.querySelector('#dev-hol-calc')?.addEventListener('click', calcWorkdays);
    renderHolidays();
    calcWorkdays();

    // ShortURL (is.gd) & QR Code (QRServer)
    const shortForm = document.querySelector('#dev-short-form');
    const shortIn = document.querySelector('#dev-short-in');
    const shortOut = document.querySelector('#dev-short-out');
    shortForm?.addEventListener('submit', async event => {
      event.preventDefault();
      shortOut.replaceChildren(el('p', '正在生成短链接…', 'radar-message'));
      try {
        const d = await fetchJson('https://is.gd/create.php?format=json&url=' + encodeURIComponent(shortIn.value.trim()));
        if (!d.shorturl) throw Error(d.errormessage || '生成失败');
        const row = el('div', null, 'wb-pwd-row');
        const link = el('a', d.shorturl, 'mono');
        link.href = d.shorturl; link.target = '_blank'; link.rel = 'noopener noreferrer';
        const btn = el('button', '复制短链', 'radar-action');
        btn.type = 'button';
        btn.addEventListener('click', () => copyText(d.shorturl, btn));
        row.append(link, btn);
        shortOut.replaceChildren(row);
      } catch (e) {
        shortOut.replaceChildren(el('p', '短链生成失败：' + e.message, 'radar-message'));
      }
    });
    const qrIn = document.querySelector('#dev-qr-in');
    const qrOut = document.querySelector('#dev-qr-out');
    function renderQr() {
      if (!qrIn || !qrOut) return;
      const val = qrIn.value.trim();
      if (!val) { qrOut.replaceChildren(); return; }
      const src = 'https://api.qrserver.com/v1/create-qr-code/?size=220x220&margin=10&data=' + encodeURIComponent(val);
      const img = el('img');
      img.src = src; img.alt = '二维码'; img.width = 220; img.height = 220;
      const dl = el('a', '下载 PNG 二维码', 'radar-action');
      dl.href = src; dl.target = '_blank'; dl.rel = 'noopener noreferrer';
      qrOut.replaceChildren(img, dl);
    }
    document.querySelector('#dev-qr-run')?.addEventListener('click', renderQr);
    renderQr();

    // Text / Config Line Diff
    const diffA = document.querySelector('#dev-diff-a');
    const diffB = document.querySelector('#dev-diff-b');
    const diffOut = document.querySelector('#dev-diff-out');
    const diffStat = document.querySelector('#dev-diff-stat');
    function runDiff() {
      if (!diffA || !diffB || !diffOut) return;
      const a = diffA.value.split(/\r?\n/), b = diffB.value.split(/\r?\n/);
      const m = a.length, n = b.length;
      if (m * n > 250000) {
        diffStat.textContent = '文本行数过大（建议单侧不超过 500 行）。';
        return;
      }
      const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
      for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
          dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
      const lines = [];
      let i = 0, j = 0, added = 0, removed = 0;
      while (i < m && j < n) {
        if (a[i] === b[j]) { lines.push(['same', '  ' + a[i]]); i++; j++; }
        else if (dp[i + 1][j] >= dp[i][j + 1]) { lines.push(['del', '- ' + a[i]]); removed++; i++; }
        else { lines.push(['add', '+ ' + b[j]]); added++; j++; }
      }
      while (i < m) { lines.push(['del', '- ' + a[i++]]); removed++; }
      while (j < n) { lines.push(['add', '+ ' + b[j++]]); added++; }
      diffStat.textContent = '新增 +' + added + ' 行 · 删除 -' + removed + ' 行';
      diffOut.replaceChildren(...lines.map(([kind, text]) => el('div', text, 'wb-diff-line is-' + kind)));
    }
    document.querySelector('#dev-diff-run')?.addEventListener('click', runDiff);
    document.querySelector('#dev-diff-swap')?.addEventListener('click', () => {
      const tmp = diffA.value; diffA.value = diffB.value; diffB.value = tmp; runDiff();
    });
    runDiff();

    // robots.txt generator
    const rOut = document.querySelector('#dev-robots-out');
    const rDisallow = document.querySelector('#dev-robots-disallow');
    const rAllow = document.querySelector('#dev-robots-allow');
    const rSitemap = document.querySelector('#dev-robots-sitemap');
    const rChecks = [...document.querySelectorAll('#dev-robots-bots input[type="checkbox"]')];
    function buildRobots() {
      if (!rOut) return;
      const lines = [];
      const disallows = rDisallow.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const allows = rAllow.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const blockBots = new Set(['GPTBot', 'ClaudeBot', 'Bytespider']);
      const selected = rChecks.filter(c => c.checked).map(c => c.value);
      for (const bot of selected) {
        lines.push('User-agent: ' + bot);
        if (blockBots.has(bot)) {
          lines.push('Disallow: /');
        } else {
          for (const a of allows) lines.push('Allow: ' + a);
          for (const d of disallows) lines.push('Disallow: ' + d);
        }
        lines.push('');
      }
      if (rSitemap.value.trim()) lines.push('Sitemap: ' + rSitemap.value.trim());
      rOut.value = lines.join('\n').trim() + '\n';
    }
    [rDisallow, rAllow, rSitemap, ...rChecks].forEach(el => el?.addEventListener('input', buildRobots));
    rChecks.forEach(el => el?.addEventListener('change', buildRobots));
    document.querySelector('#dev-robots-copy')?.addEventListener('click', e => copyText(rOut.value, e.currentTarget));
    document.querySelector('#dev-robots-download')?.addEventListener('click', () => downloadText('robots.txt', rOut.value));
    buildRobots();
  }

})();
