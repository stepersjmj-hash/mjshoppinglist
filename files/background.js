// 아이콘 클릭 → 새 탭으로 열기 (중복 방지)
chrome.action.onClicked.addListener(() => {
  const url = chrome.runtime.getURL('app.html');
  chrome.tabs.query({ url }, tabs => {
    if (tabs.length > 0) {
      chrome.tabs.update(tabs[0].id, { active: true });
      chrome.windows.update(tabs[0].windowId, { focused: true });
    } else {
      chrome.tabs.create({ url });
    }
  });
});

// 메시지 라우터
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'itemsCollected') {
    handleCollected(msg.items).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.action === 'syncToSheet') {
    syncToSheet(msg.items, msg.webhookUrl, msg.sheetName)
      .then(r => sendResponse(r))
      .catch(e => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  if (msg.action === 'fetchFromSheet') {
    fetchFromSheet(msg.webhookUrl, msg.sheetName)
      .then(r => sendResponse(r))
      .catch(e => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  if (msg.action === 'mergeItems') {
    mergeItems(msg.items || [])
      .then(r => sendResponse(r))
      .catch(e => sendResponse({ ok: false, error: e.message }));
    return true;
  }
});

// 11번가 상품명 오염 꼬리 제거 (app.js fix11stPollutedNames와 동일 패턴).
// 시트·백업에 남아 있는 "상품명 // Global Var var _IMG_PATH_ ..." 행을 불러와도 정상 항목과 중복으로 걸러지게 한다.
const POLLUTED_11ST = /\s*(?:\/\/\s*)?(?:Global Var|var _IMG_PATH_)[\s\S]*$/;
function clean11stName(i) {
  if (i && i.store === '11st' && POLLUTED_11ST.test(i.name || '')) i.name = i.name.replace(POLLUTED_11ST, '').trim();
  return i;
}

// 기존 items와 새 items 병합 (중복 제거). 시트 불러오기·백업 복원에서 사용.
async function mergeItems(incoming) {
  incoming = incoming.map(clean11stName);
  const { items = [] } = await chrome.storage.local.get('items');
  const keys = new Set(items.map(i => i.orderId + '|' + i.name + '|' + i.price));
  const naverKeys = new Set(
    items.filter(i => i.store === 'naver').map(i => `${i.name}|${i.price}|${i.date}`)
  );
  const added = incoming.filter(i => {
    if (!i) return false;
    if (keys.has(i.orderId + '|' + i.name + '|' + i.price)) return false;
    if (i.store === 'naver' && naverKeys.has(`${i.name}|${i.price}|${i.date}`)) return false;
    return true;
  });
  if (!added.length) return { ok: true, added: 0, duplicates: incoming.length };
  const merged = [...added, ...items];
  await chrome.storage.local.set({ items: merged });
  return { ok: true, added: added.length, duplicates: incoming.length - added.length };
}

async function fetchFromSheet(webhookUrl, sheetName = '구매내역') {
  if (!webhookUrl) return { ok: false, error: 'URL 미설정' };
  const sep = webhookUrl.includes('?') ? '&' : '?';
  const url = `${webhookUrl}${sep}action=fetch&sheetName=${encodeURIComponent(sheetName)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || 'fetch failed');
  return { ok: true, items: Array.isArray(data.items) ? data.items : [] };
}

async function handleCollected(newItems) {
  const { items = [] } = await chrome.storage.local.get('items');
  const byKey = new Map(items.map(i => [i.orderId + '|' + i.name + '|' + i.price, i]));
  // 네이버: 쇼핑과 페이 간 크로스소스 중복 방지 (orderId 다르더라도 name+price+date 동일 시 제외)
  const naverKeys = new Set(
    items.filter(i => i.store === 'naver').map(i => `${i.name}|${i.price}|${i.date}`)
  );
  // 수집 후 취소/반품된 주문: 기존 항목의 카테고리만 갱신 (태그 등은 유지)
  let updated = 0;
  newItems.forEach(i => {
    const ex = byKey.get(i.orderId + '|' + i.name + '|' + i.price);
    if (ex && i.category === '취소/반품' && ex.category !== '취소/반품') {
      ex.category = '취소/반품';
      updated++;
    }
  });
  const added = newItems.filter(i => {
    if (byKey.has(i.orderId + '|' + i.name + '|' + i.price)) return false;
    if (i.store === 'naver' && naverKeys.has(`${i.name}|${i.price}|${i.date}`)) return false;
    return true;
  });
  if (!added.length && !updated) return;
  const merged = [...added, ...items];
  await chrome.storage.local.set({ items: merged });
  // 앱 탭에 알림
  if (added.length) try { await chrome.runtime.sendMessage({ action: 'newItems', items: added }); } catch {}
  if (updated) try { await chrome.runtime.sendMessage({ action: 'itemsUpdated', count: updated }); } catch {}
  // 자동 동기화
  const { settings = {} } = await chrome.storage.local.get('settings');
  if (settings.autoSync && settings.webhookUrl) {
    const converted = await convertUsdItemsBg(merged, settings);
    await chrome.storage.local.set({ items: converted, settings });
    await syncToSheet(converted, settings.webhookUrl, settings.sheetName || '구매내역');
  }
}

async function convertUsdItemsBg(items, settings) {
  if (!settings.rateCache) settings.rateCache = {};
  const today = new Date().toISOString().slice(0, 10);
  const needConvert = items.filter(i => i.currency === 'USD' && !i.priceKrw && i.price);
  if (!needConvert.length) return items;
  const dates = [...new Set(needConvert.map(i => (i.date || today).slice(0, 10)))];
  const rates = {};
  for (const d of dates) {
    if (settings.rateCache[d]) { rates[d] = settings.rateCache[d]; continue; }
    try {
      const res = await fetch(`https://api.frankfurter.app/${d}?from=USD&to=KRW`);
      if (res.ok) {
        const data = await res.json();
        const rate = data?.rates?.KRW;
        if (rate) { rates[d] = rate; settings.rateCache[d] = rate; }
      }
    } catch {}
  }
  items.forEach(item => {
    if (item.currency === 'USD' && !item.priceKrw && item.price) {
      const d = (item.date || today).slice(0, 10);
      if (rates[d]) item.priceKrw = Math.round(item.price * rates[d]);
    }
  });
  return items;
}

// 태그에 이 단어가 포함된 상품은 시트로 보내지 않음 (예: "소싱", "소싱품", "발주예정")
const SYNC_EXCLUDE_TAG_WORDS = ['소싱', '발주'];

async function syncToSheet(items, webhookUrl, sheetName = '구매내역') {
  if (!webhookUrl) return { ok: false, error: 'URL 미설정' };
  const sendItems = items.filter(i =>
    !i.tags?.some(t => SYNC_EXCLUDE_TAG_WORDS.some(w => t.includes(w)))
  );
  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ items: sendItems, sheetName })
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  return { ok: true, ...data, sent: sendItems.length, excluded: items.length - sendItems.length };
}

