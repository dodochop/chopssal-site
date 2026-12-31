/* 찹쌀 어드민.
   - 연결 전(config.js 가 비어 있음): 이 컴퓨터(127.0.0.1)에서만 열리고, 데이터는 이 브라우저 안에 저장돼요.
   - 연결 후: Supabase 에 로그인해야 열리고, 데이터는 Supabase 에 저장돼요.
   '사이트에 반영'은 자사몰의 js/products.js 에서 제품 목록과 설정 값만 바꿔 써요. */

const $ = (s, el = document) => el.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const won = n => Number(n || 0).toLocaleString('ko-KR') + '원';
const uid = prefix => `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const day = iso => (iso || '').slice(0, 10);
const IS_LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const CONNECTED = !!(ADMIN_CONFIG.supabaseUrl && ADMIN_CONFIG.supabaseKey);

const ORDER_STATUS = ['결제완료', '배송준비', '배송중', '배송완료', '취소'];
const COURIERS = ['CJ대한통운', '한진택배', '롯데택배', '우체국택배', '로젠택배'];
const LOW_STOCK = 3;

const S = { products: [], orders: [], members: [], settings: null, github: null };
let store, sb, userEmail = '';

/* ---------- 저장소 ---------- */

const LocalStore = {
  read(t) { try { return JSON.parse(localStorage.getItem('chopssal-admin:' + t)) || {}; } catch { return {}; } },
  save(t, all) { localStorage.setItem('chopssal-admin:' + t, JSON.stringify(all)); },
  async list(t) { return Object.values(this.read(t)); },
  async put(t, row) { const all = this.read(t); all[row.id] = row; this.save(t, all); },
  async remove(t, id) { const all = this.read(t); delete all[id]; this.save(t, all); },
};

const SupaStore = client => ({
  async list(t) {
    const { data, error } = await client.from('admin_' + t).select('id,data');
    if (error) throw error;
    return data.map(r => ({ ...r.data, id: r.id }));
  },
  async put(t, row) {
    const { error } = await client.from('admin_' + t).upsert({ id: row.id, data: row, updated_at: new Date().toISOString() });
    if (error) throw error;
  },
  async remove(t, id) {
    const { error } = await client.from('admin_' + t).delete().eq('id', id);
    if (error) throw error;
  },
  async upload(file) {
    const ext = (file.name.match(/\.[a-z0-9]+$/i) || ['.jpg'])[0].toLowerCase();
    const path = uid('product') + ext;
    const { error } = await client.storage.from('product-images').upload(path, file, { contentType: file.type });
    if (error) throw error;
    return client.storage.from('product-images').getPublicUrl(path).data.publicUrl;
  },
});

/* ---------- 공통 화면 조각 ---------- */

function toast(text, bad = false) {
  const el = document.createElement('div');
  el.textContent = text;
  if (bad) el.className = 'bad';
  $('#toast').append(el);
  setTimeout(() => el.remove(), bad ? 6000 : 3200);
}
const fail = e => { console.error(e); toast(e.message || '문제가 생겼어요. 다시 해 볼까요?', true); };

function openDialog(title, body, foot, { submit = '', id = '' } = {}) {
  const dlg = $('#dialog');
  dlg.innerHTML = `<form class="dlg" data-submit="${submit}" data-id="${esc(id)}" novalidate>
    <div class="dlg__head"><h2>${title}</h2><button type="button" class="icon-btn" data-act="close" aria-label="닫기">✕</button></div>
    <div class="dlg__body">${body}</div>
    <div class="dlg__foot">${foot}</div>
  </form>`;
  if (!dlg.open) dlg.showModal();
}
const closeDialog = () => $('#dialog').close();
const exampleTag = row => row.example ? '<span class="tag tag--example">예시</span>' : '';

/* ---------- 제품 계산 ---------- */

const visibleProducts = () => S.products.filter(p => !p.hidden);
function variants(p) {
  const sizes = p.sizes?.length ? p.sizes : [''];
  const colors = p.colors?.length ? p.colors : [''];
  return sizes.flatMap(s => colors.map(c => [s, c].filter(Boolean).join(' / ') || '기본'));
}
const stockOf = (p, v) => Number(p.stock?.[v] || 0);
const totalStock = p => variants(p).reduce((sum, v) => sum + stockOf(p, v), 0);
const isSoldOut = p => !!p.soldout || (!!p.trackStock && totalStock(p) === 0);
const catName = id => S.settings.categories.find(c => c.id === id)?.name || id;
function thumb(p) {
  const u = p.image || p.frames?.[0] || (p.photo ? `https://images.unsplash.com/${p.photo}?auto=format&fit=crop&w=96&h=96&q=70` : '');
  if (!u) return '<span class="thumb"></span>';
  return `<img class="thumb" src="${esc(/^(https?:)?\/\//.test(u) || u.startsWith('/') ? u : '../' + u)}" alt="" loading="lazy">`;
}
const sortProducts = () => S.products.sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));

/* ---------- 자사몰 제품 파일 읽기·쓰기 ---------- */

const PUBLISH_PATH = 'js/products.js';
const b64encode = text => { let s = ''; new TextEncoder().encode(text).forEach(b => { s += String.fromCharCode(b); }); return btoa(s); };
const b64decode = b64 => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), c => c.charCodeAt(0)));

async function github(method, body) {
  const token = S.github?.token;
  if (!token) throw new Error('설정에서 GitHub 연결을 먼저 해 주세요.');
  const { githubRepo: repo, githubBranch: branch } = ADMIN_CONFIG;
  const r = await fetch(`https://api.github.com/repos/${repo}/contents/${PUBLISH_PATH}${method === 'GET' ? '?ref=' + branch : ''}`, {
    method,
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' },
    body: body ? JSON.stringify({ ...body, branch }) : undefined,
  });
  if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'GitHub 연결 열쇠가 맞지 않거나 권한이 없어요.' : `GitHub 에서 응답이 이상해요 (${r.status}).`);
  return r.json();
}

/* 지금 자사몰에 있는 제품 파일. 연결 후에는 GitHub 저장소에서, 연결 전에는 이 컴퓨터에서 읽어요 */
async function readSiteFile() {
  if (CONNECTED && S.github?.token) {
    const f = await github('GET');
    return { text: b64decode(f.content), sha: f.sha };
  }
  const r = await fetch('../' + PUBLISH_PATH, { cache: 'no-store' });
  if (!r.ok) throw new Error('자사몰의 제품 파일을 찾지 못했어요.');
  return { text: await r.text() };
}

async function writeSiteFile(text, sha) {
  if (CONNECTED) return github('PUT', { message: '어드민에서 제품과 설정 반영', content: b64encode(text), sha });
  const r = await fetch('__publish', { method: 'POST', headers: { 'X-Chopssal-Admin': '1' }, body: text });
  if (!r.ok) throw new Error(r.status === 501 || r.status === 405
    ? '이 주소에서는 파일을 바꿀 수 없어요. 어드민 전용 주소(127.0.0.1:4180)로 열어 주세요.'
    : '파일을 바꾸지 못했어요: ' + await r.text());
}

function parseSiteFile(text) {
  return new Function(text + '\n;return { PRODUCTS, CATEGORIES, SHOP_OPEN, INSTAGRAM, EXAMPLE_NOTE };')();
}

/* 제품 파일에서 값 다섯 가지만 바꿔 끼워요. 나머지 코드는 그대로 둬요 */
function buildSiteFile(text) {
  const st = S.settings;
  const products = visibleProducts().map(p => {
    const o = { id: p.id, cat: p.cat, name: p.name, price: p.price };
    if (p.tag) o.tag = p.tag;
    if (p.photo) o.photo = p.photo;
    if (p.image) o.image = p.image;
    if (p.frames?.length) o.frames = p.frames;
    o.desc = p.desc || '';
    if (isSoldOut(p)) o.soldout = true;
    if (p.sizes?.length) o.sizes = p.sizes;
    if (p.colors?.length) o.colors = p.colors;
    return o;
  });
  const lines = rows => rows.map(r => '  ' + JSON.stringify(r) + ',\n').join('');
  const str = `(['"])(?:\\\\.|(?!\\1).)*\\1`;
  const swaps = [
    [/const SHOP_OPEN = (?:true|false);/, `const SHOP_OPEN = ${!!st.shopOpen};`],
    [/const CATEGORIES = \[[\s\S]*?\n\];/, `const CATEGORIES = [\n${lines(st.categories)}];`],
    [/const PRODUCTS = \[[\s\S]*?\n\];/, `const PRODUCTS = [\n${lines(products)}];`],
    [new RegExp(`const INSTAGRAM = ${str};`), `const INSTAGRAM = ${JSON.stringify(st.instagram)};`],
    [new RegExp(`const EXAMPLE_NOTE = ${str};`), `const EXAMPLE_NOTE = ${JSON.stringify(st.exampleNote)};`],
  ];
  for (const [pattern, value] of swaps) {
    if (!pattern.test(text)) throw new Error('자사몰의 제품 파일 모양이 달라져서 안전하게 바꿀 수 없어요. 파일은 건드리지 않았어요.');
    text = text.replace(pattern, () => value);
  }
  return text;
}

async function importFromSite(first) {
  const site = parseSiteFile((await readSiteFile()).text);
  S.settings = { ...S.settings, shopOpen: !!site.SHOP_OPEN, instagram: site.INSTAGRAM, exampleNote: site.EXAMPLE_NOTE, categories: site.CATEGORIES };
  await store.put('settings', S.settings);
  for (const [i, sp] of site.PRODUCTS.entries()) {
    const old = S.products.find(p => p.id === sp.id);
    const p = {
      sizes: sp.sizes || [], colors: sp.colors || [], stock: {}, trackStock: false, hidden: false, example: first,
      ...old,
      id: sp.id, cat: sp.cat, name: sp.name, price: sp.price, tag: sp.tag || '', desc: sp.desc || '',
      photo: sp.photo || '', image: sp.image || '', frames: sp.frames || [],
      soldout: old?.trackStock ? !!old.soldout : !!sp.soldout, sort: i,
    };
    await store.put('products', p);
    if (old) Object.assign(old, p); else S.products.push(p);
  }
  S.products.filter(p => !site.PRODUCTS.some(sp => sp.id === p.id)).forEach((p, i) => { p.sort = site.PRODUCTS.length + i; });
  sortProducts();
  return site.PRODUCTS.length;
}

/* ---------- 시작 ---------- */

const loadScript = src => new Promise((ok, no) => {
  const s = document.createElement('script');
  s.src = src; s.onload = ok; s.onerror = () => no(new Error('로그인에 필요한 파일을 불러오지 못했어요. 인터넷 연결을 확인해 주세요.'));
  document.head.append(s);
});

async function boot() {
  if (CONNECTED) {
    await loadScript('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2');
    sb = supabase.createClient(ADMIN_CONFIG.supabaseUrl, ADMIN_CONFIG.supabaseKey);
    const { data } = await sb.auth.getSession();
    if (!data.session) return renderLogin();
    const { data: admin } = await sb.rpc('is_admin');
    if (!admin) { await sb.auth.signOut(); return renderLogin('이 계정은 관리자로 등록되어 있지 않아요.'); }
    userEmail = data.session.user.email;
    store = SupaStore(sb);
  } else if (IS_LOCAL) {
    store = LocalStore;
  } else {
    return renderLocked();
  }

  const [products, orders, members, settings, secrets] = await Promise.all(
    ['products', 'orders', 'members', 'settings', 'secrets'].map(t => store.list(t)));
  Object.assign(S, { products, orders, members, github: secrets.find(s => s.id === 'github') || null });
  sortProducts();
  S.settings = settings.find(s => s.id === 'site') || null;
  if (!S.settings) {
    S.settings = { id: 'site', shopOpen: false, instagram: '', exampleNote: '', categories: [], launchDate: '2027-03-08' };
    try {
      const n = await importFromSite(true);
      toast(`자사몰에 있던 제품 ${n}개를 불러왔어요.`);
    } catch (e) { await store.put('settings', S.settings); fail(e); }
  }
  render();
}

function renderLogin(message = '') {
  $('#app').className = '';
  $('#app').innerHTML = `<div class="gate"><form class="gate__box" data-submit="login" novalidate>
    <img src="../assets/favicon.svg" alt="">
    <h1>찹쌀 어드민</h1>
    <label class="field"><span>이메일</span><input type="email" name="email" autocomplete="username" required></label>
    <label class="field"><span>비밀번호</span><input type="password" name="password" autocomplete="current-password" required></label>
    <p class="err" role="alert">${esc(message)}</p>
    <button class="btn btn--fill">로그인</button>
  </form></div>`;
}

function renderLocked() {
  $('#app').className = '';
  $('#app').innerHTML = `<div class="gate"><div class="gate__box">
    <img src="../assets/favicon.svg" alt="">
    <h1>찹쌀 어드민</h1>
    <p>아직 로그인 연결이 되어 있지 않아서 열 수 없어요.</p>
    <a class="btn" href="../">자사몰로 가기</a>
  </div></div>`;
}

/* ---------- 틀 ---------- */

const VIEWS = [['home', '홈'], ['products', '제품'], ['stock', '재고'], ['orders', '주문·배송'], ['members', '회원'], ['settings', '설정']];
const currentView = () => { const v = location.hash.slice(1); return VIEWS.some(([id]) => id === v) ? v : 'home'; };
let orderFilter = '전체';

function render() {
  const view = currentView();
  const newOrders = S.orders.filter(o => !o.example && o.status === '결제완료').length;
  $('#app').className = 'shell';
  $('#app').innerHTML = `
  <aside class="side">
    <a class="brand" href="#home"><img src="../assets/favicon.svg" alt=""><span><b>찹쌀</b><span>어드민</span></span></a>
    <nav class="nav" aria-label="메뉴">${VIEWS.map(([id, name]) =>
      `<a href="#${id}"${id === view ? ' aria-current="page"' : ''}>${name}${id === 'orders' && newOrders ? `<span class="count">${newOrders}</span>` : ''}</a>`).join('')}</nav>
    <button class="btn btn--fill" data-act="publish">사이트에 반영</button>
    <div class="side__foot">
      <span>${CONNECTED ? esc(userEmail) : '이 컴퓨터 미리보기'}</span>
      <a href="../" target="_blank" rel="noopener">자사몰 보기</a>
      ${CONNECTED ? '<a href="#" data-act="logout">로그아웃</a>' : ''}
    </div>
  </aside>
  <main class="main">${PAGES[view]()}</main>`;
}
window.addEventListener('hashchange', () => { if (store) render(); });

const head = (title, sub = '', actions = '') => `<div class="head"><h1>${title}</h1>${actions}</div>${sub ? `<p class="sub" style="margin:-12px 0 20px">${sub}</p>` : ''}`;

const PAGES = {
  home() {
    const visible = visibleProducts();
    const examples = visible.filter(p => p.example).length;
    const sold = visible.filter(isSoldOut).length;
    const low = visible.filter(p => p.trackStock).flatMap(p => variants(p).filter(v => stockOf(p, v) <= LOW_STOCK)).length;
    const realOrders = S.orders.filter(o => !o.example);
    const realMembers = S.members.filter(m => !m.example);
    const exOrders = S.orders.length - realOrders.length, exMembers = S.members.length - realMembers.length;
    const dday = S.settings.launchDate ? Math.ceil((new Date(S.settings.launchDate + 'T00:00:00') - new Date()) / 864e5) : null;
    const todo = [
      !CONNECTED && '지금은 이 컴퓨터에서만 열리는 미리보기예요. 인터넷에서 로그인해 쓰려면 <a href="#settings">설정</a>의 연결 순서를 따라 주세요.',
      examples && `자사몰에 예시 제품 ${examples}개가 보이고 있어요. 실제 제품으로 바꿔 주세요. <a href="#products">제품으로 가기</a>`,
      !S.settings.shopOpen && '판매가 닫혀 있어요. 자사몰에는 가격과 장바구니가 숨겨져 있어요.',
      low && `재고가 ${LOW_STOCK}개 이하인 옵션이 ${low}가지 있어요. <a href="#stock">재고 보기</a>`,
      '결제가 아직 연결되지 않아서 실제 주문과 회원은 들어오지 않아요.',
    ].filter(Boolean);
    return `${head('홈', dday === null ? '' : dday > 0 ? `런칭 목표일(${esc(S.settings.launchDate)})까지 ${dday}일 남았어요.` : '런칭 목표일이 지났어요.')}
    <div class="stats">
      <a class="stat" href="#products"><span>자사몰에 보이는 제품</span><b>${visible.length}</b><small>${examples ? `그중 예시 ${examples}개` : '모두 실제 제품'}</small></a>
      <a class="stat" href="#stock"><span>품절</span><b>${sold}</b><small>재고 적음 ${low}가지</small></a>
      <a class="stat" href="#orders"><span>새 주문</span><b>${realOrders.filter(o => o.status === '결제완료').length}</b><small>${exOrders ? `예시 ${exOrders}건은 세지 않았어요` : '결제 연결 전'}</small></a>
      <a class="stat" href="#members"><span>회원</span><b>${realMembers.length}</b><small>${exMembers ? `예시 ${exMembers}명은 세지 않았어요` : '결제 연결 전'}</small></a>
      <a class="stat" href="#settings"><span>판매</span><b>${S.settings.shopOpen ? '열림' : '닫힘'}</b><small>설정에서 바꿔요</small></a>
    </div>
    <div class="card card--pad"><h2 style="font-size:17px;margin-bottom:12px">살펴볼 것</h2>
      <ul class="todo">${todo.map(t => `<li><span aria-hidden="true">•</span><span>${t}</span></li>`).join('')}</ul></div>`;
  },

  products() {
    const rows = S.products.map((p, i) => `<tr>
      <td><div class="cell-name">${thumb(p)}<span><b>${esc(p.name)} ${exampleTag(p)}</b><small>${esc(catName(p.cat))}${p.sizes?.length || p.colors?.length ? ' · ' + esc([...(p.sizes || []), ...(p.colors || [])].join(', ')) : ''}</small></span></div></td>
      <td class="num">${won(p.price)}</td>
      <td>${p.hidden ? '<span class="tag tag--off">숨김</span>' : isSoldOut(p) ? '<span class="tag tag--warn">품절</span>' : '<span class="tag tag--ok">보임</span>'}</td>
      <td class="num">${p.trackStock ? totalStock(p) + '개' : '<span class="sub">관리 안 함</span>'}</td>
      <td><div class="row-actions">
        <button class="icon-btn" data-act="move" data-id="${esc(p.id)}" data-dir="-1" aria-label="${esc(p.name)} 위로" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button class="icon-btn" data-act="move" data-id="${esc(p.id)}" data-dir="1" aria-label="${esc(p.name)} 아래로" ${i === S.products.length - 1 ? 'disabled' : ''}>↓</button>
        <button class="btn btn--sm btn--quiet" data-act="editProduct" data-id="${esc(p.id)}">고치기</button>
      </div></td></tr>`).join('');
    return `${head('제품', '여기서 고친 뒤 ‘사이트에 반영’을 눌러야 자사몰에 보여요. 순서는 자사몰에 나오는 순서예요.',
      '<button class="btn btn--fill" data-act="editProduct">제품 추가</button>')}
    <div class="card"><div class="table-wrap">${S.products.length ? `<table>
      <thead><tr><th>제품</th><th class="num">가격</th><th>상태</th><th class="num">재고</th><th></th></tr></thead><tbody>${rows}</tbody></table>`
      : '<div class="empty"><p>아직 제품이 없어요.</p><button class="btn" data-act="editProduct">첫 제품 추가</button></div>'}</div></div>`;
  },

  stock() {
    const tracked = S.products.filter(p => p.trackStock);
    const rest = S.products.filter(p => !p.trackStock);
    const rows = tracked.flatMap(p => variants(p).map((v, i, all) => {
      const n = stockOf(p, v);
      return `<tr>${i === 0 ? `<td rowspan="${all.length}"><div class="cell-name">${thumb(p)}<span><b>${esc(p.name)} ${exampleTag(p)}</b><small>모두 ${totalStock(p)}개</small></span></div></td>` : ''}
        <td>${esc(v)}</td>
        <td>${n === 0 ? '<span class="tag tag--warn">품절</span>' : n <= LOW_STOCK ? '<span class="tag tag--example">적음</span>' : ''}</td>
        <td class="num"><input class="stock-input" type="number" min="0" step="1" value="${n}" data-change="stock" data-id="${esc(p.id)}" data-variant="${esc(v)}" aria-label="${esc(p.name)} ${esc(v)} 수량"></td></tr>`;
    })).join('');
    return `${head('재고', '수량은 직접 적어요. 결제를 연결하면 주문이 들어올 때 자동으로 줄어들게 할 수 있어요. 모든 옵션이 0이면 자사몰에 품절로 나와요.')}
    <div class="card"><div class="table-wrap">${tracked.length ? `<table>
      <thead><tr><th>제품</th><th>옵션</th><th></th><th class="num">수량</th></tr></thead><tbody>${rows}</tbody></table>`
      : '<div class="empty"><p>재고를 관리하는 제품이 아직 없어요. 아래에서 켜 주세요.</p></div>'}</div></div>
    ${rest.length ? `<div class="section"><h2>재고를 관리하지 않는 제품</h2><p class="sub">켜면 사이즈·색별로 수량을 적을 수 있어요.</p>
      <div class="card"><table><tbody>${rest.map(p => `<tr><td><div class="cell-name">${thumb(p)}<span><b>${esc(p.name)} ${exampleTag(p)}</b></span></div></td>
        <td><div class="row-actions"><button class="btn btn--sm btn--quiet" data-act="trackOn" data-id="${esc(p.id)}">재고 관리 켜기</button></div></td></tr>`).join('')}</tbody></table></div></div>` : ''}`;
  },

  orders() {
    const list = S.orders.filter(o => orderFilter === '전체' || o.status === orderFilter).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const hasExample = S.orders.some(o => o.example);
    const rows = list.map(o => `<tr class="row-link" data-act="openOrder" data-id="${esc(o.id)}" tabindex="0">
      <td><b>${esc(o.id)}</b> ${exampleTag(o)}</td><td>${esc(day(o.createdAt))}</td><td>${esc(o.name)}</td>
      <td>${esc(o.items[0]?.name || '')}${o.items.length > 1 ? ` 외 ${o.items.length - 1}건` : ''}</td>
      <td class="num">${won(o.total)}</td><td><span class="tag ${o.status === '취소' ? 'tag--off' : o.status === '배송완료' ? 'tag--ok' : ''}">${esc(o.status)}</span></td>
      <td>${esc(o.tracking ? `${o.courier} ${o.tracking}` : '')}</td></tr>`).join('');
    return `${head('주문·배송')}
    <div class="note"><span>결제가 아직 연결되지 않아서 실제 주문은 들어오지 않아요. 화면을 써 볼 수 있게 예시 주문을 넣을 수 있고, 예시에는 ‘예시’ 딱지가 붙어요.</span>
      ${hasExample ? '<button class="btn btn--sm" data-act="clearExamples" data-table="orders">예시 주문 지우기</button>' : '<button class="btn btn--sm" data-act="addExampleOrders">예시 주문 넣어 보기</button>'}</div>
    <div class="toolbar" role="group" aria-label="상태로 걸러 보기">${['전체', ...ORDER_STATUS].map(s =>
      `<button class="chip" data-act="filterOrders" data-status="${s}" aria-pressed="${s === orderFilter}">${s} ${s === '전체' ? S.orders.length : S.orders.filter(o => o.status === s).length}</button>`).join('')}</div>
    <div class="card"><div class="table-wrap">${list.length ? `<table>
      <thead><tr><th>주문번호</th><th>날짜</th><th>주문자</th><th>상품</th><th class="num">금액</th><th>상태</th><th>송장</th></tr></thead><tbody>${rows}</tbody></table>`
      : `<div class="empty"><p>${S.orders.length ? '이 상태의 주문이 없어요.' : '아직 주문이 없어요.'}</p></div>`}</div></div>`;
  },

  members() {
    const hasExample = S.members.some(m => m.example);
    const rows = [...S.members].sort((a, b) => b.joinedAt.localeCompare(a.joinedAt)).map(m => `<tr class="row-link" data-act="openMember" data-id="${esc(m.id)}" tabindex="0">
      <td><b>${esc(m.name)}</b> ${exampleTag(m)}</td><td>${esc(m.email)}</td><td>${esc(m.dog || '')}</td><td>${esc(day(m.joinedAt))}</td>
      <td class="num">${S.orders.filter(o => o.memberId === m.id).length}건</td><td>${m.marketing ? '받음' : '안 받음'}</td></tr>`).join('');
    return `${head('회원')}
    <div class="note"><span>회원 가입 기능이 아직 자사몰에 없어서 실제 회원은 없어요. 화면을 써 볼 수 있게 예시 회원을 넣을 수 있어요.</span>
      ${hasExample ? '<button class="btn btn--sm" data-act="clearExamples" data-table="members">예시 회원 지우기</button>' : '<button class="btn btn--sm" data-act="addExampleMembers">예시 회원 넣어 보기</button>'}</div>
    <div class="card"><div class="table-wrap">${rows ? `<table>
      <thead><tr><th>이름</th><th>이메일</th><th>함께 사는 강아지</th><th>가입일</th><th class="num">주문</th><th>소식 받기</th></tr></thead><tbody>${rows}</tbody></table>`
      : '<div class="empty"><p>아직 회원이 없어요.</p></div>'}</div></div>`;
  },

  settings() {
    const st = S.settings;
    return `${head('설정', '여기서 바꾼 것도 ‘사이트에 반영’을 눌러야 자사몰에 보여요.')}
    <div class="card card--pad switch-row">
      <div><b>판매 ${st.shopOpen ? '열림' : '닫힘'}</b><p class="sub">${st.shopOpen ? '자사몰에 가격, 장바구니, 담기 단추가 보여요.' : '자사몰에 가격과 장바구니가 숨겨지고 ‘준비 중’으로 보여요.'}</p></div>
      <button class="btn ${st.shopOpen ? '' : 'btn--fill'}" data-act="toggleShop">${st.shopOpen ? '판매 닫기' : '판매 열기'}</button>
    </div>
    <form class="section form" data-submit="settings" novalidate>
      <h2>공지와 기본 정보</h2>
      <label class="field"><span>안내 문구</span><textarea name="exampleNote">${esc(st.exampleNote)}</textarea><small>판매를 열기 전, 자사몰에 보이는 안내예요.</small></label>
      <div class="grid2">
        <label class="field"><span>인스타그램 주소</span><input type="url" name="instagram" value="${esc(st.instagram)}"></label>
        <label class="field"><span>런칭 목표일</span><input type="date" name="launchDate" value="${esc(st.launchDate || '')}"><small>홈의 남은 날 계산에만 써요.</small></label>
      </div>
      <div><h2>제품 분류</h2><p class="sub" style="margin-bottom:12px">왼쪽은 주소에 쓰는 영어 이름, 오른쪽은 자사몰에 보이는 이름이에요.</p>
        <div id="cats">${st.categories.map(c => catRow(c)).join('')}</div>
        <button type="button" class="btn btn--sm btn--quiet" data-act="addCat">분류 추가</button></div>
      <p class="err" role="alert"></p>
      <div><button class="btn btn--fill">설정 저장</button></div>
    </form>
    <div class="section"><h2>자사몰에서 다시 불러오기</h2><p class="sub">자사몰 파일을 직접 고친 뒤에 눌러요. 자사몰에 있는 제품과 분류로 어드민을 맞춰요. 재고 수량과 숨긴 제품은 그대로 남아요.</p>
      <button class="btn btn--quiet" data-act="reimport">자사몰에서 다시 불러오기</button></div>
    <div class="section"><h2>연결</h2>${CONNECTED ? `
      <p class="sub">로그인 연결됨 (${esc(userEmail)}). ‘사이트에 반영’은 GitHub 저장소 ${esc(ADMIN_CONFIG.githubRepo)} 의 제품 파일을 바꿔요.</p>
      <form class="form card card--pad" data-submit="github" novalidate>
        <label class="field"><span>GitHub 연결 열쇠 ${S.github?.token ? '<span class="tag tag--ok">저장됨</span>' : '<span class="tag tag--warn">없음</span>'}</span>
          <input type="password" name="token" autocomplete="off" placeholder="${S.github?.token ? '바꿀 때만 새로 넣어요' : 'github_pat_…'}">
          <small>GitHub 의 Fine-grained token 을 이 저장소 하나에만, Contents 읽기·쓰기 권한으로 만들어 넣어요. 관리자만 읽을 수 있게 저장돼요.</small></label>
        <div><button class="btn">열쇠 저장</button></div>
      </form>` : `
      <div class="note note--plain"><span>지금은 이 컴퓨터에서만 열리는 미리보기예요. 데이터는 이 브라우저 안에만 저장되고, ‘사이트에 반영’은 이 컴퓨터의 자사몰 파일을 바꿔요. chopssal.com 에는 그 파일을 올린 뒤에 보여요.</span></div>
      <p class="sub">인터넷에서 로그인해 쓰려면: ① Supabase 에 가입해 프로젝트를 만들고 ② admin/setup.sql 맨 위에 적힌 순서대로 설정한 뒤 ③ 프로젝트 주소와 공개용 키를 admin/config.js 에 넣어요.</p>`}</div>`;
  },
};

const catRow = (c = { id: '', name: '' }) => `<div class="cat-row">
  <input type="text" name="catId" value="${esc(c.id)}" placeholder="bag" aria-label="분류 영어 이름" ${c.id ? 'readonly' : ''}>
  <input type="text" name="catName" value="${esc(c.name)}" placeholder="이동가방" aria-label="분류 이름">
  <button type="button" class="icon-btn" data-act="removeCat" aria-label="분류 지우기">✕</button></div>`;

/* ---------- 창: 제품, 주문, 회원 ---------- */

function productDialog(p) {
  const v = p || { name: '', cat: S.settings.categories[0]?.id, price: '', tag: '', desc: '', image: '', frames: [], sizes: [], colors: [] };
  openDialog(p ? '제품 고치기' : '제품 추가', `<div class="form">
    <label class="field"><span>이름</span><input type="text" name="name" value="${esc(v.name)}" required></label>
    <div class="grid2">
      <label class="field"><span>분류</span><select name="cat">${S.settings.categories.map(c => `<option value="${esc(c.id)}"${c.id === v.cat ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
      <label class="field"><span>가격 (원)</span><input type="number" name="price" min="0" step="100" value="${esc(v.price)}" required></label>
    </div>
    ${p ? '' : '<label class="field"><span>주소에 쓸 영어 이름 (선택)</span><input type="text" name="id" placeholder="front-bag"><small>영어 소문자, 숫자, 빼기(-)만 써요. 비워 두면 자동으로 정해져요. 나중에 바꿀 수 없어요.</small></label>'}
    <label class="field"><span>설명</span><textarea name="desc">${esc(v.desc)}</textarea></label>
    <label class="field"><span>딱지 (선택)</span><input type="text" name="tag" value="${esc(v.tag)}" placeholder="첫 제품"></label>
    <label class="field"><span>사진 주소</span><input type="text" name="image" value="${esc(v.image)}" placeholder="assets/products/bag-cream.jpg">
      <small>${v.photo && !v.image ? '지금은 Unsplash 의 예시 사진이 보여요. ' : ''}자사몰 폴더 안의 파일 경로나 인터넷 주소를 넣어요.</small></label>
    ${store.upload ? '<label class="field"><span>사진 올리기</span><input type="file" accept="image/*" data-change="uploadImage"><small>올리면 위 사진 주소가 자동으로 채워져요.</small></label>' : ''}
    <label class="field"><span>돌려 보기 사진 (선택)</span><textarea name="frames" placeholder="한 줄에 사진 주소 하나씩">${esc((v.frames || []).join('\n'))}</textarea><small>흰 배경에서 돌려 가며 찍은 사진을 차례로 넣으면 자사몰에서 돌려 볼 수 있어요.</small></label>
    <div class="grid2">
      <label class="field"><span>사이즈</span><input type="text" name="sizes" value="${esc((v.sizes || []).join(', '))}" placeholder="S, M"><small>쉼표로 나눠 적어요.</small></label>
      <label class="field"><span>색</span><input type="text" name="colors" value="${esc((v.colors || []).join(', '))}" placeholder="크림, 블랙"></label>
    </div>
    <div class="checks">
      <label class="check"><input type="checkbox" name="trackStock"${v.trackStock ? ' checked' : ''}><span>재고 수량을 관리해요 <small class="sub">(모든 옵션이 0이면 자동으로 품절)</small></span></label>
      <label class="check"><input type="checkbox" name="soldout"${v.soldout ? ' checked' : ''}><span>품절로 표시해요</span></label>
      <label class="check"><input type="checkbox" name="hidden"${v.hidden ? ' checked' : ''}><span>자사몰에서 숨겨요</span></label>
      <label class="check"><input type="checkbox" name="example"${v.example ? ' checked' : ''}><span>예시 제품이에요 <small class="sub">(실제로 팔 제품이 아님)</small></span></label>
    </div>
    <p class="err" role="alert"></p></div>`,
  `${p ? '<button type="button" class="btn btn--danger left" data-act="deleteProduct">지우기</button>' : ''}
   <button type="button" class="btn btn--quiet" data-act="close">취소</button><button class="btn btn--fill">저장</button>`,
  { submit: 'product', id: p?.id });
}

function orderDialog(o) {
  openDialog(`주문 ${esc(o.id)} ${exampleTag(o)}`, `
    <dl class="kv"><dt>주문일</dt><dd>${esc(day(o.createdAt))}</dd><dt>주문자</dt><dd>${esc(o.name)} · ${esc(o.phone)}</dd><dt>받는 곳</dt><dd>${esc(o.address)}</dd>
      <dt>상품</dt><dd>${o.items.map(i => `${esc(i.name)}${i.option ? ` (${esc(i.option)})` : ''} × ${i.qty} · ${won(i.price * i.qty)}`).join('<br>')}</dd><dt>합계</dt><dd><b>${won(o.total)}</b></dd></dl>
    <div class="form">
      <label class="field"><span>상태</span><select name="status">${ORDER_STATUS.map(s => `<option${s === o.status ? ' selected' : ''}>${s}</option>`).join('')}</select></label>
      <div class="grid2">
        <label class="field"><span>택배사</span><select name="courier"><option value="">고르기</option>${COURIERS.map(c => `<option${c === o.courier ? ' selected' : ''}>${c}</option>`).join('')}</select></label>
        <label class="field"><span>송장 번호</span><input type="text" name="tracking" inputmode="numeric" value="${esc(o.tracking || '')}"></label>
      </div>
      <label class="field"><span>메모</span><textarea name="memo">${esc(o.memo || '')}</textarea></label>
      <p class="err" role="alert"></p></div>`,
  '<button type="button" class="btn btn--quiet" data-act="close">취소</button><button class="btn btn--fill">저장</button>',
  { submit: 'order', id: o.id });
}

function memberDialog(m) {
  const orders = S.orders.filter(o => o.memberId === m.id);
  openDialog(`${esc(m.name)} ${exampleTag(m)}`, `
    <dl class="kv"><dt>이메일</dt><dd>${esc(m.email)}</dd><dt>전화</dt><dd>${esc(m.phone)}</dd><dt>강아지</dt><dd>${esc(m.dog || '적지 않음')}</dd>
      <dt>가입일</dt><dd>${esc(day(m.joinedAt))}</dd><dt>소식 받기</dt><dd>${m.marketing ? '받음' : '안 받음'}</dd>
      <dt>주문</dt><dd>${orders.length ? orders.map(o => `${esc(o.id)} · ${esc(o.status)} · ${won(o.total)}`).join('<br>') : '없음'}</dd></dl>
    <label class="field"><span>메모</span><textarea name="memo">${esc(m.memo || '')}</textarea></label>`,
  '<button type="button" class="btn btn--quiet" data-act="close">취소</button><button class="btn btn--fill">저장</button>',
  { submit: 'member', id: m.id });
}

/* ---------- 예시 데이터 (지어낸 것. 항상 example: true 로 표시) ---------- */

function exampleOrders() {
  const ps = visibleProducts();
  if (!ps.length) throw new Error('제품이 하나는 있어야 예시 주문을 만들 수 있어요.');
  const ago = d => new Date(Date.now() - d * 864e5).toISOString();
  const item = (p, qty) => ({ productId: p.id, name: p.name, option: variants(p)[0] === '기본' ? '' : variants(p)[0], qty, price: p.price });
  return [['결제완료', 0, 1], ['배송준비', 1, 2], ['배송중', 3, 1], ['배송완료', 9, 1]].map(([status, d, qty], i) => {
    const items = [item(ps[i % ps.length], qty)];
    return {
      id: `EX-${String(i + 1).padStart(3, '0')}`, example: true, createdAt: ago(d), memberId: S.members.filter(m => m.example)[i]?.id || '',
      name: `예시 주문자 ${i + 1}`, phone: '010-0000-0000', address: '예시 주소 (실제 주소가 아니에요)',
      items, total: items.reduce((s, it) => s + it.price * it.qty, 0), status,
      courier: d >= 3 ? 'CJ대한통운' : '', tracking: d >= 3 ? '000000000000' : '', memo: '',
    };
  });
}
const exampleMembers = () => [1, 2, 3].map(i => ({
  id: `EXM-${i}`, example: true, name: `예시 회원 ${i}`, email: `example${i}@example.com`, phone: '010-0000-0000',
  dog: ['말티즈 · 3kg', '푸들 · 4kg', ''][i - 1], joinedAt: new Date(Date.now() - i * 5 * 864e5).toISOString(), marketing: i !== 2, memo: '',
}));

/* ---------- 누르면 하는 일 ---------- */

let pendingPublish = null;

const A = {
  close: closeDialog,
  async logout() { await sb.auth.signOut(); location.reload(); },

  editProduct(el) { productDialog(S.products.find(p => p.id === el.dataset.id)); },
  async deleteProduct(el) {
    const id = el.closest('form').dataset.id;
    const p = S.products.find(x => x.id === id);
    if (!confirm(`‘${p.name}’을(를) 지울까요? 되돌릴 수 없어요. 잠깐 내리려면 ‘자사몰에서 숨겨요’를 쓰면 돼요.`)) return;
    await store.remove('products', id);
    S.products = S.products.filter(x => x.id !== id);
    closeDialog(); render(); toast('제품을 지웠어요.');
  },
  async move(el) {
    const i = S.products.findIndex(p => p.id === el.dataset.id), j = i + Number(el.dataset.dir);
    [S.products[i], S.products[j]] = [S.products[j], S.products[i]];
    S.products.forEach((p, n) => { p.sort = n; });
    await Promise.all([S.products[i], S.products[j]].map(p => store.put('products', p)));
    render();
    $(`[data-act="move"][data-id="${CSS.escape(el.dataset.id)}"][data-dir="${el.dataset.dir}"]`)?.focus();
  },
  async trackOn(el) {
    const p = S.products.find(x => x.id === el.dataset.id);
    p.trackStock = true;
    await store.put('products', p);
    render(); toast('재고 관리를 켰어요. 수량을 적어 주세요.');
  },

  filterOrders(el) { orderFilter = el.dataset.status; render(); },
  openOrder(el) { orderDialog(S.orders.find(o => o.id === el.dataset.id)); },
  openMember(el) { memberDialog(S.members.find(m => m.id === el.dataset.id)); },
  async addExampleOrders() {
    const rows = exampleOrders();
    for (const r of rows) await store.put('orders', r);
    S.orders.push(...rows); render(); toast('예시 주문을 넣었어요.');
  },
  async addExampleMembers() {
    const rows = exampleMembers();
    for (const r of rows) await store.put('members', r);
    S.members.push(...rows); render(); toast('예시 회원을 넣었어요.');
  },
  async clearExamples(el) {
    const t = el.dataset.table;
    for (const r of S[t].filter(x => x.example)) await store.remove(t, r.id);
    S[t] = S[t].filter(x => !x.example);
    render(); toast('예시를 지웠어요.');
  },

  async toggleShop() {
    const st = S.settings;
    const examples = visibleProducts().filter(p => p.example).length;
    if (!st.shopOpen && !confirm(`판매를 열까요? ‘사이트에 반영’을 누르면 자사몰에 가격과 장바구니가 보여요.${examples ? `\n\n예시 제품 ${examples}개가 아직 보이는 상태예요.` : ''}\n결제는 아직 연결되지 않았어요.`)) return;
    st.shopOpen = !st.shopOpen;
    await store.put('settings', st);
    render(); toast(st.shopOpen ? '판매를 열었어요. 반영하면 자사몰에 보여요.' : '판매를 닫았어요. 반영하면 자사몰에 보여요.');
  },
  addCat() { $('#cats').insertAdjacentHTML('beforeend', catRow()); $('#cats .cat-row:last-child input').focus(); },
  removeCat(el) {
    const row = el.closest('.cat-row'), id = $('[name=catId]', row).value;
    const used = S.products.filter(p => p.cat === id).length;
    if (id && used) return toast(`이 분류를 쓰는 제품이 ${used}개 있어서 지울 수 없어요.`, true);
    row.remove();
  },
  async reimport() {
    if (!confirm('자사몰에 있는 제품과 설정으로 어드민을 맞출까요? 어드민에서 고치고 아직 반영하지 않은 내용은 자사몰 것으로 바뀌어요.')) return;
    const n = await importFromSite(false);
    render(); toast(`자사몰의 제품 ${n}개로 맞췄어요.`);
  },

  async publish() {
    const cur = await readSiteFile();
    const next = buildSiteFile(cur.text);
    if (next === cur.text) return toast('자사몰과 같아요. 반영할 것이 없어요.');
    const visible = visibleProducts(), examples = visible.filter(p => p.example).length;
    const noPhoto = visible.filter(p => !p.image && !p.photo && !p.frames?.length);
    pendingPublish = { ...cur, next };
    openDialog('사이트에 반영', `
      <dl class="kv"><dt>제품</dt><dd>${visible.length}개 보임 · 품절 ${visible.filter(isSoldOut).length}개 · 숨김 ${S.products.length - visible.length}개</dd>
        <dt>판매</dt><dd>${S.settings.shopOpen ? '열림 (가격과 장바구니가 보여요)' : '닫힘 (‘준비 중’으로 보여요)'}</dd>
        <dt>바뀌는 곳</dt><dd>${CONNECTED ? `GitHub 저장소의 ${PUBLISH_PATH}. 1~2분 뒤 chopssal.com 에 보여요.` : `이 컴퓨터의 ${PUBLISH_PATH}. chopssal.com 에는 이 파일을 올린 뒤에 보여요.`}</dd></dl>
      ${examples && S.settings.shopOpen ? `<div class="note"><span>판매가 열려 있는데 예시 제품 ${examples}개가 보이는 상태예요.</span></div>` : ''}
      ${noPhoto.length ? `<div class="note"><span>사진이 없는 제품이 있어요: ${esc(noPhoto.map(p => p.name).join(', '))}. 자사몰에서 사진이 깨져 보여요.</span></div>` : ''}
      <p class="sub">제품 목록, 분류, 판매 스위치, 안내 문구, 인스타그램 주소만 바꿔요. ${CONNECTED ? '' : '바꾸기 전 파일은 admin/backup 에 한 벌 남겨요.'}</p>`,
    '<button type="button" class="btn btn--quiet" data-act="close">취소</button><button type="button" class="btn btn--fill" data-act="publishGo">반영하기</button>');
  },
  async publishGo(el) {
    el.disabled = true;
    try {
      await writeSiteFile(pendingPublish.next, pendingPublish.sha);
      closeDialog();
      toast(CONNECTED ? '반영했어요. 1~2분 뒤 chopssal.com 에 보여요.' : '이 컴퓨터의 자사몰 파일에 반영했어요.');
    } finally { el.disabled = false; }
  },
};

/* 값이 바뀌면 하는 일 */
const C = {
  async stock(el) {
    const p = S.products.find(x => x.id === el.dataset.id);
    const n = Math.max(0, Math.floor(Number(el.value) || 0));
    p.stock = { ...p.stock, [el.dataset.variant]: n };
    await store.put('products', p);
    render();
    $(`[data-change="stock"][data-id="${CSS.escape(p.id)}"][data-variant="${CSS.escape(el.dataset.variant)}"]`)?.focus();
  },
  async uploadImage(el) {
    if (!el.files[0]) return;
    toast('사진을 올리고 있어요…');
    $('[name=image]', el.form).value = await store.upload(el.files[0]);
    toast('사진을 올렸어요. 저장을 눌러 주세요.');
  },
};

/* 저장 단추를 누르면 하는 일 */
const F = {
  async login(form) {
    const { email, password } = Object.fromEntries(new FormData(form));
    const { error } = await sb.auth.signInWithPassword({ email, password });
    if (error) { $('.err', form).textContent = '이메일이나 비밀번호가 맞지 않아요.'; return; }
    $('#app').textContent = '불러오는 중이에요…';
    await boot();
  },

  async product(form) {
    const d = Object.fromEntries(new FormData(form));
    const old = S.products.find(p => p.id === form.dataset.id);
    const list = (v, sep) => v.split(sep).map(s => s.trim()).filter(Boolean);
    const id = old ? old.id : (d.id.trim() || uid('p'));
    const p = {
      photo: '', stock: {}, sort: S.products.length, ...old, id,
      name: d.name.trim(), cat: d.cat, price: Math.round(Number(d.price)), tag: d.tag.trim(), desc: d.desc.trim(),
      image: d.image.trim(), frames: list(d.frames, '\n'), sizes: list(d.sizes, ','), colors: list(d.colors, ','),
      trackStock: 'trackStock' in d, soldout: 'soldout' in d, hidden: 'hidden' in d, example: 'example' in d,
    };
    const err = !p.name ? '이름을 적어 주세요.'
      : !(p.price >= 0) || d.price === '' ? '가격을 숫자로 적어 주세요.'
      : !p.cat ? '분류가 없어요. 설정에서 분류를 먼저 만들어 주세요.'
      : !/^[a-z0-9][a-z0-9-]*$/.test(id) ? '주소에 쓸 이름은 영어 소문자, 숫자, 빼기(-)만 쓸 수 있어요.'
      : !old && S.products.some(x => x.id === id) ? '같은 주소 이름을 쓰는 제품이 이미 있어요.'
      : !p.hidden && !p.image && !p.photo && !p.frames.length ? '사진이 없으면 자사몰에서 깨져 보여요. 사진 주소를 넣거나 ‘자사몰에서 숨겨요’를 켜 주세요.' : '';
    if (err) { $('.err', form).textContent = err; return; }
    await store.put('products', p);
    if (old) Object.assign(old, p); else S.products.push(p);
    closeDialog(); render(); toast('저장했어요. ‘사이트에 반영’을 누르면 자사몰에 보여요.');
  },

  async order(form) {
    const d = Object.fromEntries(new FormData(form));
    const o = S.orders.find(x => x.id === form.dataset.id);
    if (['배송중', '배송완료'].includes(d.status) && !(d.courier && d.tracking.trim())) {
      $('.err', form).textContent = '배송중으로 바꾸려면 택배사와 송장 번호를 적어 주세요.'; return;
    }
    Object.assign(o, { status: d.status, courier: d.courier, tracking: d.tracking.trim(), memo: d.memo.trim() });
    await store.put('orders', o);
    closeDialog(); render(); toast('주문을 저장했어요.');
  },

  async member(form) {
    const m = S.members.find(x => x.id === form.dataset.id);
    m.memo = new FormData(form).get('memo').trim();
    await store.put('members', m);
    closeDialog(); render(); toast('메모를 저장했어요.');
  },

  async settings(form) {
    const fd = new FormData(form);
    const ids = fd.getAll('catId').map(s => s.trim()), names = fd.getAll('catName').map(s => s.trim());
    const categories = ids.map((id, i) => ({ id, name: names[i] }));
    const err = categories.some(c => !c.id || !c.name) ? '분류의 영어 이름과 보이는 이름을 모두 적어 주세요.'
      : categories.some(c => !/^[a-z0-9][a-z0-9-]*$/.test(c.id)) ? '분류의 영어 이름은 영어 소문자, 숫자, 빼기(-)만 쓸 수 있어요.'
      : new Set(ids).size !== ids.length ? '같은 영어 이름의 분류가 두 개 있어요.'
      : S.products.find(p => !ids.includes(p.cat)) ? '제품이 쓰고 있는 분류는 지울 수 없어요.' : '';
    if (err) { $('.err', form).textContent = err; return; }
    Object.assign(S.settings, { exampleNote: fd.get('exampleNote').trim(), instagram: fd.get('instagram').trim(), launchDate: fd.get('launchDate'), categories });
    await store.put('settings', S.settings);
    render(); toast('설정을 저장했어요.');
  },

  async github(form) {
    const token = new FormData(form).get('token').trim();
    if (!token) return toast('열쇠를 넣어 주세요.', true);
    S.github = { id: 'github', token };
    await store.put('secrets', S.github);
    render(); toast('열쇠를 저장했어요.');
  },
};

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  if (el.tagName === 'A') e.preventDefault();
  Promise.resolve().then(() => A[el.dataset.act](el)).catch(fail);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.matches('tr[data-act]')) e.target.click();
});
document.addEventListener('change', e => {
  const el = e.target.closest('[data-change]');
  if (el) Promise.resolve().then(() => C[el.dataset.change](el)).catch(fail);
});
document.addEventListener('submit', e => {
  e.preventDefault();
  const fn = F[e.target.dataset.submit];
  if (fn) Promise.resolve().then(() => fn(e.target)).catch(fail);
});

boot().catch(e => { $('#app').textContent = '어드민을 열지 못했어요. 새로 고침해 볼까요?'; fail(e); });
