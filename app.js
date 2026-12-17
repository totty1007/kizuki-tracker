(() => {
  'use strict';

  // 工場出荷時のデフォルト構成。エリア編成が変わっても書き換えず、
  // 設定タブの「初期設定に戻す」の復元先として残す。
  const DEFAULT_AREA_ORDER = ['第1エリア', '第2エリア', '第3エリア', '第4エリア', '第5エリア', '第6エリア', '九州北エリア', '九州南エリア'];
  const DEFAULT_AREA_STORES = {
    '第1エリア': ['葛西駅前', '妙典駅前', 'IY木場', '船堀TB', '門前仲町', 'アリオ葛西', '南砂町スナモ', 'イオン八千代緑が丘'],
    '第2エリア': ['瑞江', '本八幡', '平井', 'IY四街道', 'ユニモちはら台', 'イオンマリンピア', 'アリオ蘇我', 'アリオ北砂'],
    '第3エリア': ['曳舟', '綾瀬', 'FP八潮', 'AM新鎌ケ谷', 'イオン新松戸', '北千住', '松戸西口', 'イオン水戸内原'],
    '第4エリア': ['あさか台', 'PW東松山', 'ときわ台', 'LG川口', 'ステラタウン', 'アリオ鷲宮', 'イオン上尾', '新所沢'],
    '第5エリア': ['西国分寺', '保谷', 'ひばりヶ丘', '清瀬', '千歳烏山', '入間', '調布', '東久留米', 'FP若葉台'],
    '第6エリア': ['成城学園前', 'イオン新浦安', '蒲田', '町田', '旗の台', '京急蒲田', '金沢文庫', 'NC新浦安'],
    '九州北エリア': ['みらい長崎', 'イオン佐賀大和', 'イオン三光', 'おのだサンパーク', 'サンリブ小倉'],
    '九州南エリア': ['イオン都城', 'イオン宮崎', 'イオン延岡SC', '宮交シティ'],
  };
  const DEFAULT_AREA = '第6エリア';

  // 実際に使用するエリア構成(設定タブで編集可能・IndexedDBに保存)。
  // 初期値はデフォルト構成のコピーで、loadAreaConfig()で保存済みの内容に置き換わる。
  let AREA_ORDER = [...DEFAULT_AREA_ORDER];
  let AREA_STORES = JSON.parse(JSON.stringify(DEFAULT_AREA_STORES));
  let currentArea = DEFAULT_AREA;
  let STORES = [];

  function storesForArea(area) {
    const list = AREA_STORES[area] || AREA_STORES[DEFAULT_AREA] || AREA_STORES[AREA_ORDER[0]] || [];
    return [...list, 'その他', '全体'];
  }

  // ---------- IndexedDB storage (replaces window.storage from Claude Artifacts) ----------
  const idbStorage = (() => {
    const DB_NAME = 'kizuki-moushiokuri-db';
    const STORE_NAME = 'kv';
    let dbPromise = null;
    let available = typeof indexedDB !== 'undefined';

    function open() {
      if (dbPromise) return dbPromise;
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(STORE_NAME)) {
            req.result.createObjectStore(STORE_NAME);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      return dbPromise;
    }

    async function get(key) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const r = tx.objectStore(STORE_NAME).get(key);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    }

    async function set(key, value) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }

    return { get, set, get available() { return available; }, markUnavailable() { available = false; } };
  })();

  // ---------- App state ----------
  let entries = [];
  let storageAvailable = true;

  // ---------- Area/store configuration persistence ----------
  // 気付き・申し送りの記録データ(entriesキー)とは完全に別のキーに保存する。
  // エリア構成を編集・リセットしても記録データには一切影響しない。
  const AREA_CONFIG_KEY = 'areaConfig';

  function isValidAreaConfig(cfg) {
    return !!cfg && Array.isArray(cfg.order) && cfg.order.length > 0 && cfg.stores && typeof cfg.stores === 'object'
      && cfg.order.every(a => typeof a === 'string' && a.trim() !== '' && Array.isArray(cfg.stores[a]));
  }

  async function loadAreaConfig() {
    let cfg = null;
    try {
      cfg = await idbStorage.get(AREA_CONFIG_KEY);
    } catch (e) {
      cfg = null;
    }
    if (isValidAreaConfig(cfg)) {
      AREA_ORDER = [...cfg.order];
      AREA_STORES = {};
      cfg.order.forEach(a => { AREA_STORES[a] = [...cfg.stores[a]]; });
    } else {
      // 初回起動時など未保存の場合はデフォルト構成を保存しておく(移行)
      AREA_ORDER = [...DEFAULT_AREA_ORDER];
      AREA_STORES = JSON.parse(JSON.stringify(DEFAULT_AREA_STORES));
      await saveAreaConfig();
    }
  }

  async function saveAreaConfig() {
    await idbStorage.set(AREA_CONFIG_KEY, {
      order: [...AREA_ORDER],
      stores: JSON.parse(JSON.stringify(AREA_STORES)),
    });
  }

  // ---------- Google Drive direct upload (optional; falls back to shareOrDownload) ----------
  const driveSync = (() => {
    const CLIENT_ID = '614632344728-nub88bg4gt5ur7phspcqfraprrdgn0ck.apps.googleusercontent.com';
    const API_KEY = 'AIzaSyCbJd8tJxRPRNMDla_2SGEzHArOyerap0M';
    const SCOPE = 'https://www.googleapis.com/auth/drive.file';
    // 保存先として選ぶべきフォルダ名(PCの 4_幹部会議報告書\店舗状況 に同期されるフォルダ)。
    // 「第6エリア」などエリアフォルダは、この中にアプリが自動で作る。
    const EXPECTED_BASE = '店舗状況';

    let tokenClient = null;
    let accessToken = null;
    let tokenExpiresAt = 0;
    let gisReady = false;
    let gapiReady = false;

    // 連携情報(保存先フォルダID)は IndexedDB と localStorage の両方に持つ。
    // ブラウザのストレージ自動削除(iOS Safari の数日ルール、容量逼迫時の退避など)で
    // 片方が消えても、もう片方から自動復元して「勝手に未連携に戻る」のを防ぐため。
    const LS_FOLDER_ID = 'kizuki.driveFolderId';
    const LS_FOLDER_NAME = 'kizuki.driveFolderName';

    function lsGet(key) {
      try { return window.localStorage.getItem(key); } catch (e) { return null; }
    }

    function lsSet(key, value) {
      try {
        if (value === null || value === undefined) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, value);
      } catch (e) { /* プライベートモード等で使えなくても致命的ではない */ }
    }

    function loadScript(src) {
      return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src;
        s.async = true;
        s.onload = resolve;
        s.onerror = () => reject(new Error('failed to load ' + src));
        document.head.appendChild(s);
      });
    }

    async function ensureGis() {
      if (gisReady) return;
      if (!(window.google && window.google.accounts && window.google.accounts.oauth2)) {
        await loadScript('https://accounts.google.com/gsi/client');
      }
      tokenClient = window.google.accounts.oauth2.initTokenClient({
        client_id: CLIENT_ID,
        scope: SCOPE,
        callback: () => {},
      });
      gisReady = true;
    }

    async function ensureGapiPicker() {
      if (gapiReady) return;
      if (!window.gapi) {
        await loadScript('https://apis.google.com/js/api.js');
      }
      await new Promise((resolve) => window.gapi.load('picker', resolve));
      gapiReady = true;
    }

    function requestToken(interactive) {
      return new Promise((resolve, reject) => {
        // ユーザー操作外のポップアップがブロックされると応答が返らず「保存中」で固まる。
        // 15秒で諦めて auth-failed として扱う(失敗は画面に出す)。
        const timer = setTimeout(() => reject({ error: 'timeout' }), 15000);
        tokenClient.error_callback = () => { clearTimeout(timer); reject({ error: 'popup' }); };
        tokenClient.callback = (resp) => {
          clearTimeout(timer);
          if (resp.error) { reject(resp); return; }
          accessToken = resp.access_token;
          tokenExpiresAt = Date.now() + (resp.expires_in - 60) * 1000;
          resolve(accessToken);
        };
        // 対話時は毎回アカウント選択画面を出す。'consent' だけだとブラウザで
        // ログイン中のアカウントが自動で使われ、連携先アカウントを変えられない。
        tokenClient.requestAccessToken({ prompt: interactive ? 'select_account consent' : '' });
      });
    }

    async function getToken(interactive) {
      await ensureGis();
      if (accessToken && Date.now() < tokenExpiresAt) return accessToken;
      return requestToken(interactive);
    }

    // フォルダ選択ビューを1つ作る。configure が失敗してもピッカー全体が
    // 壊れないよう、作れなかったビューは null を返して呼び出し側で捨てる。
    function newFolderView(configure) {
      try {
        const view = new window.google.picker.DocsView(window.google.picker.ViewId.FOLDERS)
          .setIncludeFolders(true)
          .setSelectFolderEnabled(true)
          .setMimeTypes('application/vnd.google-apps.folder');
        if (configure) configure(view);
        return view;
      } catch (e) {
        return null;
      }
    }

    // 連携中フォルダの親フォルダIDを取る。ピッカーを「前回と同じ階層」で
    // 開くために使う(4_幹部会議報告書店舗状況のように深い場所でも開いた瞬間に目的地が並ぶ)。
    async function getParentFolderId(token, folderId) {
      try {
        const res = await fetch(
          'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(folderId) + '?fields=parents',
          { headers: { Authorization: 'Bearer ' + token } }
        );
        if (!res.ok) return null;
        const data = await res.json();
        return (data.parents && data.parents[0]) || null;
      } catch (e) {
        return null;
      }
    }

    async function pickFolder() {
      await ensureGapiPicker();
      const token = await getToken(true);

      // 前回の保存先が分かっていれば、その親フォルダを起点にしたビューを先頭に置く。
      let parentId = null;
      const current = await getFolderInfo();
      if (current) parentId = await getParentFolderId(token, current.id);

      const views = [];
      if (parentId) {
        views.push(newFolderView((v) => { v.setParent(parentId); v.setLabel('前回と同じ場所'); }));
      }
      // ドライブ側で保存先フォルダに★を付けておけば、ここから一発で選べる。
      views.push(newFolderView((v) => { v.setStarred(true); v.setLabel('スター付き'); }));
      views.push(newFolderView((v) => { v.setLabel('マイドライブ'); }));

      const usableViews = views.filter(Boolean);
      if (usableViews.length === 0) usableViews.push(newFolderView());

      return new Promise((resolve) => {
        const builder = new window.google.picker.PickerBuilder()
          .setOAuthToken(token)
          .setDeveloperKey(API_KEY)
          .setCallback((data) => {
            if (data.action === window.google.picker.Action.PICKED) {
              const doc = data.docs[0];
              resolve({ id: doc.id, name: doc.name });
            } else if (data.action === window.google.picker.Action.CANCEL) {
              resolve(null);
            }
          });
        usableViews.forEach((v) => { if (v) builder.addView(v); });
        builder.build().setVisible(true);
      });
    }

    async function saveFolder(id, name) {
      // 先に localStorage を書く。IndexedDB 側が失敗しても控えが残るようにするため。
      lsSet(LS_FOLDER_ID, id);
      lsSet(LS_FOLDER_NAME, name || '');
      try {
        await idbStorage.set('driveFolderId', id);
        await idbStorage.set('driveFolderName', name || '');
      } catch (e) { /* localStorage 側だけでも次回起動時に復元できる */ }
    }

    // メモリ上のトークンを捨て、可能なら失効させる。次回の認証でアカウントを選び直せる。
    function dropToken() {
      const old = accessToken;
      accessToken = null;
      tokenExpiresAt = 0;
      try {
        if (old && window.google && window.google.accounts && window.google.accounts.oauth2) {
          window.google.accounts.oauth2.revoke(old, () => {});
        }
      } catch (e) { /* 失効に失敗しても次回の認証には影響しない */ }
    }

    async function connect(areaName, confirmFn) {
      // 保存先変更のたびにアカウント選択からやり直す(アカウント誤りの修正用)。
      dropToken();
      const folder = await pickFolder();
      if (!folder) return null;
      // 想定外のフォルダ(特にエリア名と同名=二重フォルダの元)は確認を挟む。
      if (confirmFn && folder.name !== EXPECTED_BASE) {
        const warn = folder.name === areaName
          ? `「${folder.name}」を選びました。保存先は1つ上の「${EXPECTED_BASE}」を選ぶのが正しいです。\nこのフォルダ(「${folder.name}」)の直下にそのまま保存してよいですか？`
          : `「${EXPECTED_BASE}」ではなく「${folder.name}」を選びました。\nPCに同期されない場所だと、出力してもPCに届きません。「${folder.name}」でよいですか？`;
        if (!(await confirmFn(warn))) return { cancelled: true };
      }
      await saveFolder(folder.id, folder.name);
      return folder;
    }

    // 「フォルダID」そのものでも、ドライブのURLを貼り付けても受け付ける。
    function extractFolderId(raw) {
      if (!raw) return null;
      const text = String(raw).trim();
      const m = text.match(/\/folders\/([A-Za-z0-9_-]+)/);
      if (m) return m[1];
      return /^[A-Za-z0-9_-]{10,}$/.test(text) ? text : null;
    }

    // フォルダIDを直接指定して連携する。連携が切れたときに、深い階層の
    // フォルダをピッカーで探し直さずに復旧するための入口。
    // drive.file スコープでは一度ピッカーで選んだフォルダへのアクセス権が
    // 残るため、IDさえ控えてあれば選び直さずに戻せる。
    async function connectByFolderId(rawId) {
      const id = extractFolderId(rawId);
      if (!id) return { ok: false, reason: 'invalid-id' };

      let token;
      try {
        dropToken();
        token = await getToken(true);
      } catch (e) {
        return { ok: false, reason: 'auth-failed' };
      }

      let res;
      try {
        res = await fetch(
          'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) + '?fields=id,name,mimeType',
          { headers: { Authorization: 'Bearer ' + token } }
        );
      } catch (e) {
        return { ok: false, reason: 'network-error' };
      }
      if (!res.ok) return { ok: false, reason: 'no-access' };

      const meta = await res.json();
      if (meta.mimeType !== 'application/vnd.google-apps.folder') {
        return { ok: false, reason: 'not-a-folder' };
      }
      await saveFolder(meta.id, meta.name);
      return { ok: true, folder: { id: meta.id, name: meta.name } };
    }

    async function disconnect() {
      dropToken();
      lsSet(LS_FOLDER_ID, null);
      lsSet(LS_FOLDER_NAME, null);
      try {
        await idbStorage.set('driveFolderId', null);
        await idbStorage.set('driveFolderName', null);
      } catch (e) { /* 控えは既に消してあるので復活しない */ }
    }

    async function getFolderInfo() {
      let id = null;
      let name = null;
      try {
        id = await idbStorage.get('driveFolderId');
        name = await idbStorage.get('driveFolderName');
      } catch (e) {
        id = null;
        name = null;
      }

      if (id) {
        // IndexedDB を正として、控えが欠けていれば書き足しておく。
        if (lsGet(LS_FOLDER_ID) !== id) {
          lsSet(LS_FOLDER_ID, id);
          lsSet(LS_FOLDER_NAME, name || '');
        }
        return { id, name, restored: false };
      }

      // IndexedDB 側が消えている場合は控えから復元する(勝手に未連携に戻る対策)。
      const backupId = lsGet(LS_FOLDER_ID);
      if (!backupId) return null;
      const backupName = lsGet(LS_FOLDER_NAME) || '(保存先フォルダ)';
      try {
        await idbStorage.set('driveFolderId', backupId);
        await idbStorage.set('driveFolderName', backupName);
      } catch (e) { /* 書き戻せなくても今回の起動では使える */ }
      return { id: backupId, name: backupName, restored: true };
    }

    function arrayBufferToBase64(buffer) {
      let binary = '';
      const bytes = new Uint8Array(buffer);
      const chunkSize = 0x8000;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
      }
      return btoa(binary);
    }

    async function uploadWithToken(token, folderId, blob, filename, mimeType) {
      // 同名ファイルが既にあれば上書き更新する((1)(2)の重複ファイルを作らない)。
      let existingId = null;
      try {
        const q = `'${folderId}' in parents and name = '${escapeForDriveQuery(filename)}' and trashed = false`;
        const lr = await fetch(
          `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id)&spaces=drive`,
          { headers: { Authorization: 'Bearer ' + token } }
        );
        if (lr.ok) {
          const ld = await lr.json();
          if (ld.files && ld.files.length > 0) existingId = ld.files[0].id;
        } else if (lr.status === 401) {
          return lr;
        }
      } catch (e) { /* 検索に失敗したら新規作成で続行 */ }
      const metadata = existingId ? { name: filename } : { name: filename, parents: [folderId] };
      const boundary = 'kizuki_tracker_boundary_314159265358979';
      const base64Data = arrayBufferToBase64(await blob.arrayBuffer());
      const body =
        `--${boundary}\r\n` +
        'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
        JSON.stringify(metadata) + '\r\n' +
        `--${boundary}\r\n` +
        `Content-Type: ${mimeType}\r\n` +
        'Content-Transfer-Encoding: base64\r\n\r\n' +
        base64Data + '\r\n' +
        `--${boundary}--`;

      const url = existingId
        ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart&fields=id,name`
        : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name';
      return fetch(url, {
        method: existingId ? 'PATCH' : 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body,
      });
    }

    // 選んだ連携フォルダの直下に、エリアごとのサブフォルダを自動作成/再利用する。
    // 複数エリアで同じ連携フォルダを共有しても、出力ファイルが混ざらないようにするため。
    // セッション内キャッシュのみ(IndexedDBには保存しない): エリア構成は今後も変わりうるため、
    // 毎回「今のエリア名」で検索/作成することで常に最新のエリア名のフォルダに揃える。
    //
    // キャッシュには「解決済みのID」ではなく「進行中のPromise」を入れる。
    // 週次出力とCSV出力をほぼ同時に押した場合など、findOrCreateAreaFolderが
    // 短時間に複数回呼ばれても、2回目以降は1回目の検索/作成が終わるのを待って
    // 同じフォルダIDを使い回す(同名フォルダが複数できてしまうのを防ぐ)。
    const areaFolderPromiseCache = new Map();

    function escapeForDriveQuery(name) {
      return name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    }

    async function findOrCreateAreaFolderUncached(token, baseFolderId, areaName) {
      const q = `'${baseFolderId}' in parents and name = '${escapeForDriveQuery(areaName)}' `
        + `and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
      const listRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&spaces=drive`,
        { headers: { Authorization: 'Bearer ' + token } }
      );
      if (listRes.ok) {
        const listData = await listRes.json();
        if (listData.files && listData.files.length > 0) {
          return listData.files[0].id;
        }
      }

      const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: areaName,
          mimeType: 'application/vnd.google-apps.folder',
          parents: [baseFolderId],
        }),
      });
      if (!createRes.ok) throw new Error('area folder creation failed: ' + createRes.status);
      const created = await createRes.json();
      return created.id;
    }

    function findOrCreateAreaFolder(token, baseFolderId, areaName) {
      const cacheKey = baseFolderId + '::' + areaName;
      if (areaFolderPromiseCache.has(cacheKey)) return areaFolderPromiseCache.get(cacheKey);

      const promise = findOrCreateAreaFolderUncached(token, baseFolderId, areaName)
        .catch((e) => {
          // 失敗した場合はキャッシュから外し、次回の呼び出しで再挑戦できるようにする
          areaFolderPromiseCache.delete(cacheKey);
          throw e;
        });
      areaFolderPromiseCache.set(cacheKey, promise);
      return promise;
    }

    async function upload(blob, filename, mimeType, areaName) {
      const folder = await getFolderInfo();
      if (!folder) return { ok: false, reason: 'not-configured' };

      let token;
      try {
        token = await getToken(false);
      } catch (e) {
        // 自動取得に失敗したら、ボタン操作の直後なので対話式で取り直す
        try { token = await getToken(true); } catch (e2) { return { ok: false, reason: 'auth-failed' }; }
      }

      try {
        let targetFolderId = folder.id;
        let targetLabel = folder.name;
        let fellBack = false;
        // 連携フォルダがエリア名と同名なら、その中にさらに同名フォルダを作らず直下へ保存する(二重ネスト防止)。
        if (areaName && folder.name !== areaName) {
          try {
            targetFolderId = await findOrCreateAreaFolder(token, folder.id, areaName);
            targetLabel = `${folder.name}/${areaName}`;
          } catch (e) {
            // サブフォルダの作成/検索に失敗した場合は、連携フォルダ直下へフォールバック
            // (アップロード自体を失敗させて記録データを失うことがないようにする)。呼び出し側で警告表示する。
            targetFolderId = folder.id;
            targetLabel = folder.name;
            fellBack = true;
          }
        }

        let res = await uploadWithToken(token, targetFolderId, blob, filename, mimeType);
        if (!res.ok && res.status === 401) {
          // 失効済みトークンを使い回さないよう破棄してから取り直す
          accessToken = null;
          tokenExpiresAt = 0;
          try { token = await getToken(true); } catch (e) { return { ok: false, reason: 'auth-failed' }; }
          res = await uploadWithToken(token, targetFolderId, blob, filename, mimeType);
        }
        if (!res.ok) {
          if (res.status === 404 || res.status === 403) {
            areaFolderPromiseCache.clear();
            return { ok: false, reason: 'folder-gone' };
          }
          return { ok: false, reason: 'upload-failed' };
        }
        let saved = null;
        try { saved = await res.json(); } catch (e) { /* 応答が読めなくても保存自体は成功 */ }
        return { ok: true, folderName: targetLabel, fellBack, savedName: saved && saved.name };
      } catch (e) {
        return { ok: false, reason: 'network-error' };
      }
    }

    return { connect, connectByFolderId, disconnect, getFolderInfo, upload, EXPECTED_BASE };
  })();

  // ブラウザによるストレージの自動削除(iOS Safari の数日ルール、容量逼迫時の退避など)を
  // 避けるため、永続化を要求する。記録データと連携情報が勝手に消える事故を減らすのが目的。
  // 拒否されても動作には影響しないので、失敗は握りつぶす。
  async function requestPersistentStorage() {
    try {
      if (!navigator.storage || !navigator.storage.persist) return;
      if (navigator.storage.persisted && await navigator.storage.persisted()) return;
      await navigator.storage.persist();
    } catch (e) { /* 未対応ブラウザでは何もしない */ }
  }

  // ---------- Utilities ----------
  function genId() {
    return 'e' + Date.now() + String(Math.floor(Math.random() * 1000)).padStart(3, '0');
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function formatDateTime(iso) {
    const d = new Date(iso);
    return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function formatDateOnly(d) {
    return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
  }

  function formatYYYYMMDD(d) {
    return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
  }

  // 複数エリアで出力フォルダを共有しても、ファイル名でどのエリアの出力か判別できるようにする。
  // ファイル名に使えない文字だけ念のため置換(エリア名は自由入力のため)。
  function sanitizeForFilename(name) {
    return String(name).replace(/[\\/:*?"<>|]/g, '_');
  }

  let toastTimer = null;
  function showToast(message, ms) {
    const toast = document.getElementById('toast');
    toast.textContent = message;
    toast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), ms || 2200);
  }

  // ---------- Persistence ----------
  async function loadEntries() {
    if (!idbStorage.available) {
      storageAvailable = false;
      entries = [];
      return;
    }
    try {
      const stored = await idbStorage.get('entries');
      entries = Array.isArray(stored) ? stored : [];
    } catch (e) {
      storageAvailable = false;
      idbStorage.markUnavailable();
      entries = [];
    }
    updateWarningBanner();
  }

  async function saveEntries() {
    if (!idbStorage.available) {
      storageAvailable = false;
      updateWarningBanner();
      return false;
    }
    try {
      await idbStorage.set('entries', entries);
      return true;
    } catch (e) {
      storageAvailable = false;
      idbStorage.markUnavailable();
      updateWarningBanner();
      return false;
    }
  }

  function updateWarningBanner() {
    document.getElementById('warningBanner').style.display = storageAvailable ? 'none' : 'block';
  }

  // ---------- Tab navigation ----------
  function initTabs() {
    const buttons = document.querySelectorAll('.tab-btn');
    buttons.forEach(btn => {
      btn.addEventListener('click', () => {
        buttons.forEach(b => b.classList.remove('active'));
        document.querySelectorAll('.tabpanel').forEach(p => p.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
        if (btn.dataset.tab === 'list') renderList();
        if (btn.dataset.tab === 'backup') renderTotalCount();
        if (btn.dataset.tab === 'settings') renderSettingsTab();
        window.scrollTo(0, 0);
      });
    });
  }

  // ---------- Input tab ----------
  let selectedType = '気付き';
  let selectedStatus = '未対応';
  let selectedImportance = '通常';

  function rebuildStoreSelects() {
    const storeSelect = document.getElementById('storeSelect');
    storeSelect.innerHTML = '';
    STORES.forEach(s => {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = s;
      storeSelect.appendChild(opt);
    });

    const filterStore = document.getElementById('filterStore');
    filterStore.innerHTML = '';
    const allOpt = document.createElement('option');
    allOpt.value = '';
    allOpt.textContent = '店舗:すべて';
    filterStore.appendChild(allOpt);
    STORES.forEach(s => {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = s;
      filterStore.appendChild(opt);
    });
  }

  function populateAreaSelectOptions() {
    const areaSelect = document.getElementById('areaSelect');
    areaSelect.innerHTML = '';
    AREA_ORDER.forEach(a => {
      const opt = document.createElement('option');
      opt.value = a;
      opt.textContent = a;
      areaSelect.appendChild(opt);
    });
    areaSelect.value = currentArea;
  }

  async function initAreaSelect() {
    const areaSelect = document.getElementById('areaSelect');

    const saved = await idbStorage.get('currentArea');
    currentArea = AREA_ORDER.includes(saved) ? saved : DEFAULT_AREA;
    if (!AREA_ORDER.includes(currentArea)) currentArea = AREA_ORDER[0] || DEFAULT_AREA;

    populateAreaSelectOptions();
    STORES = storesForArea(currentArea);

    areaSelect.addEventListener('change', async () => {
      currentArea = areaSelect.value;
      STORES = storesForArea(currentArea);
      await idbStorage.set('currentArea', currentArea);
      await refreshDriveStatus();
      rebuildStoreSelects();
      renderList();
      showToast(`担当エリアを「${currentArea}」に変更しました`);
    });
  }

  // 設定タブでエリア構成を保存した後に呼ぶ: 現在選択中のエリアが
  // 削除/改名されていればフォールバックし、関連UIを一通り作り直す。
  // 戻り値: フォールバックが発生した場合は切替後のエリア名、なければnull。
  async function applyAreaConfigChange() {
    let switchedTo = null;
    if (!AREA_ORDER.includes(currentArea)) {
      currentArea = AREA_ORDER.includes(DEFAULT_AREA) ? DEFAULT_AREA : (AREA_ORDER[0] || DEFAULT_AREA);
      await idbStorage.set('currentArea', currentArea);
      switchedTo = currentArea;
    }
    populateAreaSelectOptions();
    STORES = storesForArea(currentArea);
    rebuildStoreSelects();
    renderList();
    await refreshDriveStatus();
    return switchedTo;
  }

  function initSegments() {
    const typeSegment = document.getElementById('typeSegment');
    typeSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      selectedType = btn.dataset.value;
      [...typeSegment.children].forEach(b => b.classList.toggle('selected', b === btn));
      document.getElementById('statusField').style.display = selectedType === '申し送り' ? 'block' : 'none';
    });

    const statusSegment = document.getElementById('statusSegment');
    statusSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      selectedStatus = btn.dataset.value;
      [...statusSegment.children].forEach(b => b.classList.toggle('selected', b === btn));
    });

    const importanceSegment = document.getElementById('importanceSegment');
    importanceSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      selectedImportance = btn.dataset.value;
      [...importanceSegment.children].forEach(b => b.classList.toggle('selected', b === btn));
    });
  }

  let pendingReload = false;   // 入力中に新しい版が届いたとき、再読込を記録後まで延期する印
  let submitting = false;   // 記録の送信中。連打による二重登録を防ぐ
  let entriesReady = false;   // 過去の記録の読み込みが終わったか。終わる前に記録すると、履歴が1件に置き換わるおそれがある
  const DRAFT_KEY = 'kizuki_content_draft';
  function saveDraft(v) { try { if (v) localStorage.setItem(DRAFT_KEY, v); else localStorage.removeItem(DRAFT_KEY); } catch (e) { /* 保存できなくても入力は続けられる */ } }
  async function handleSubmit() {
    if (submitting) return;
    if (!entriesReady) { showToast('記録を読み込み中です。少し待ってからもう一度押してください', 3000); return; }
    const contentInput = document.getElementById('contentInput');
    const content = contentInput.value.trim();
    if (!content) {
      showToast('内容を入力してください');
      return;
    }
    const entry = {
      id: genId(),
      datetime: new Date().toISOString(),
      store: document.getElementById('storeSelect').value,
      type: selectedType,
      importance: selectedImportance,
      status: selectedType === '申し送り' ? selectedStatus : '',
      content,
    };
    submitting = true;
    const submitBtn = document.getElementById('submitBtn');
    if (submitBtn) submitBtn.disabled = true;
    contentInput.readOnly = true;   // 保存を待つ間に打った文字が、成功後の消去で失われないようにする
    entries.unshift(entry);
    let saved = false;
    try { saved = await saveEntries(); } finally {
      submitting = false;
      contentInput.readOnly = false;
      if (submitBtn) submitBtn.disabled = false;
    }
    if (!saved) {
      // 保存失敗時は入力を消さず、成功トーストも出さない(再入力の手間と誤認を防ぐ)。一覧に載せた行も取り消す(再度押すと二重登録になるため)
      entries = entries.filter(e => e.id !== entry.id);
      renderList(); renderTotalCount();
      showToast('保存できませんでした。入力は残してあります。画面上部の警告を確認してください', 6000);
      return;
    }
    saveDraft('');
    contentInput.value = '';
    showToast('記録しました');
    if (pendingReload) setTimeout(() => window.location.reload(), 1500);   // 入力中に延期した更新を、記録後に行う
  }

  // ---------- List tab ----------
  function renderList() {
    const storeFilter = document.getElementById('filterStore').value;
    const typeFilter = document.getElementById('filterType').value;
    const statusFilter = document.getElementById('filterStatus').value;

    const filtered = entries.filter(e => {
      if (storeFilter && e.store !== storeFilter) return false;
      if (typeFilter && e.type !== typeFilter) return false;
      if (statusFilter && e.status !== statusFilter) return false;
      return true;
    });

    const listEl = document.getElementById('entryList');
    listEl.innerHTML = '';

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = '該当する記録がありません';
      listEl.appendChild(empty);
      return;
    }

    filtered.forEach(entry => {
      const card = document.createElement('div');
      card.className = 'entry-card';

      const chips = document.createElement('div');
      chips.className = 'chips';

      const storeChip = document.createElement('span');
      storeChip.className = 'chip store';
      storeChip.textContent = entry.store;
      chips.appendChild(storeChip);

      const typeChip = document.createElement('span');
      typeChip.className = 'chip type-' + entry.type;
      typeChip.textContent = entry.type;
      chips.appendChild(typeChip);

      const impChip = document.createElement('span');
      impChip.className = 'chip imp-' + entry.importance;
      impChip.textContent = entry.importance;
      chips.appendChild(impChip);

      if (entry.type === '申し送り' && entry.status) {
        const statusChip = document.createElement('span');
        statusChip.className = 'chip status-' + entry.status;
        statusChip.textContent = entry.status;
        chips.appendChild(statusChip);
      }

      card.appendChild(chips);

      const contentEl = document.createElement('div');
      contentEl.className = 'entry-content';
      contentEl.textContent = entry.content;
      card.appendChild(contentEl);

      const footer = document.createElement('div');
      footer.className = 'entry-footer';

      const dateEl = document.createElement('span');
      dateEl.textContent = formatDateTime(entry.datetime);
      footer.appendChild(dateEl);

      const delBtn = document.createElement('button');
      delBtn.className = 'delete-btn';
      delBtn.textContent = '削除';
      delBtn.addEventListener('click', () => handleDelete(entry.id));
      footer.appendChild(delBtn);

      card.appendChild(footer);
      listEl.appendChild(card);
    });
  }

  async function handleDelete(id) {
    if (!confirm('この記録を削除しますか?')) return;
    entries = entries.filter(e => e.id !== id);
    await saveEntries();
    renderList();
  }

  function initListFilters() {
    ['filterStore', 'filterType', 'filterStatus'].forEach(id => {
      document.getElementById(id).addEventListener('change', renderList);
    });
  }

  // ---------- Export (Excel) ----------
  function buildWorkbook(rangeStart, rangeEnd) {
    const target = entries.filter(e => {
      const t = new Date(e.datetime).getTime();
      return t >= rangeStart.getTime() && t <= rangeEnd.getTime();
    });

    if (target.length === 0) return null;

    const storeOrder = (s) => {
      const idx = STORES.indexOf(s);
      return idx === -1 ? STORES.length : idx;
    };
    target.sort((a, b) => {
      const so = storeOrder(a.store) - storeOrder(b.store);
      if (so !== 0) return so;
      if (a.store !== b.store) return a.store < b.store ? -1 : 1;
      return new Date(a.datetime).getTime() - new Date(b.datetime).getTime();
    });

    // --- サマリーシート ---
    // エリア切替後は過去の担当エリアの店舗名がSTORESに含まれないため、
    // 実データに登場する店舗名も必ずMapに含めて集計漏れを防ぐ
    const summaryMap = new Map();
    STORES.forEach(s => summaryMap.set(s, { store: s, kizuki: 0, moushiokuri: 0, kinkyu: 0, mitaiou: 0 }));
    target.forEach(e => {
      if (!summaryMap.has(e.store)) {
        summaryMap.set(e.store, { store: e.store, kizuki: 0, moushiokuri: 0, kinkyu: 0, mitaiou: 0 });
      }
      const row = summaryMap.get(e.store);
      if (e.type === '気付き') row.kizuki++;
      if (e.type === '申し送り') row.moushiokuri++;
      if (e.importance === '緊急') row.kinkyu++;
      if (e.type === '申し送り' && e.status === '未対応') row.mitaiou++;
    });

    const orderedStoreNames = [...STORES, ...[...summaryMap.keys()].filter(s => !STORES.includes(s))];
    const summaryRows = orderedStoreNames.map(s => summaryMap.get(s)).filter(r => r.kizuki + r.moushiokuri > 0);
    const totalRow = summaryRows.reduce((acc, r) => ({
      store: '合計',
      kizuki: acc.kizuki + r.kizuki,
      moushiokuri: acc.moushiokuri + r.moushiokuri,
      kinkyu: acc.kinkyu + r.kinkyu,
      mitaiou: acc.mitaiou + r.mitaiou,
    }), { store: '合計', kizuki: 0, moushiokuri: 0, kinkyu: 0, mitaiou: 0 });

    const summaryAOA = [
      ['店舗', '気付き件数', '申し送り件数', 'うち緊急件数', 'うち未対応(申し送り)件数'],
      ...summaryRows.map(r => [r.store, r.kizuki, r.moushiokuri, r.kinkyu, r.mitaiou]),
      [totalRow.store, totalRow.kizuki, totalRow.moushiokuri, totalRow.kinkyu, totalRow.mitaiou],
      [],
      ['対象期間', `${formatDateOnly(rangeStart)} 〜 ${formatDateOnly(rangeEnd)}`],
      ['出力日時', formatDateTime(new Date().toISOString())],
    ];
    const summarySheet = XLSX.utils.aoa_to_sheet(summaryAOA);
    summarySheet['!cols'] = [{ wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 20 }];

    // --- 全データシート ---
    const allDataAOA = [
      ['日時', '店舗', '種別', '重要度', '対応状況', '内容'],
      ...target.map(e => [
        formatDateTime(e.datetime),
        e.store,
        e.type,
        e.importance,
        e.status || '-',
        e.content,
      ]),
    ];
    const allDataSheet = XLSX.utils.aoa_to_sheet(allDataAOA);
    allDataSheet['!cols'] = [{ wch: 16 }, { wch: 12 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 50 }];

    // --- 未対応の申し送りシート ---
    const pending = target.filter(e => e.type === '申し送り' && e.status === '未対応');
    const pendingAOA = pending.length > 0
      ? [
        ['日時', '店舗', '重要度', '内容'],
        ...pending.map(e => [formatDateTime(e.datetime), e.store, e.importance, e.content]),
      ]
      : [['未対応の申し送りはありません']];
    const pendingSheet = XLSX.utils.aoa_to_sheet(pendingAOA);
    pendingSheet['!cols'] = [{ wch: 16 }, { wch: 12 }, { wch: 10 }, { wch: 50 }];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, summarySheet, 'サマリー');
    XLSX.utils.book_append_sheet(wb, allDataSheet, '全データ');
    XLSX.utils.book_append_sheet(wb, pendingSheet, '未対応の申し送り');
    return wb;
  }

  let exporting = false;
  async function exportExcel(rangeStart, rangeEnd, filePrefix) {
    if (exporting) return; // 連打による二重出力を防ぐ
    const wb = buildWorkbook(rangeStart, rangeEnd);
    if (!wb) {
      showToast('この期間のデータがありません');
      return;
    }
    exporting = true;
    const btns = ['weeklyExportBtn', 'rangeExportBtn'].map(id => document.getElementById(id));
    const labels = btns.map(b => b.textContent);
    btns.forEach(b => { b.disabled = true; b.textContent = '保存中…'; });
    try {
      await exportExcelInner(wb, rangeStart, rangeEnd, filePrefix);
    } finally {
      btns.forEach((b, i) => { b.disabled = false; b.textContent = labels[i]; });
      exporting = false;
    }
  }

  async function exportExcelInner(wb, rangeStart, rangeEnd, filePrefix) {
    const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    const blob = new Blob([wbout], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const filename = `${filePrefix}まとめ_${sanitizeForFilename(currentArea)}_${formatYYYYMMDD(rangeStart)}-${formatYYYYMMDD(rangeEnd)}.xlsx`;
    await saveExportFile(blob, filename, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  }

  function initExportTab() {
    document.getElementById('weeklyExportBtn').addEventListener('click', () => {
      const end = new Date();
      end.setHours(23, 59, 59, 999);
      const start = new Date();
      start.setDate(start.getDate() - 6);
      start.setHours(0, 0, 0, 0);
      exportExcel(start, end, '週次');
    });

    document.getElementById('rangeExportBtn').addEventListener('click', () => {
      const startVal = document.getElementById('rangeStart').value;
      const endVal = document.getElementById('rangeEnd').value;
      if (!startVal || !endVal) {
        showToast('開始日・終了日を指定してください');
        return;
      }
      const start = new Date(startVal + 'T00:00:00');
      const end = new Date(endVal + 'T23:59:59.999');
      if (start > end) {
        showToast('開始日が終了日より後になっています');
        return;
      }
      exportExcel(start, end, '期間');
    });
  }

  // ---------- Backup tab (CSV) ----------
  function csvEscape(value) {
    const s = value == null ? '' : String(value);
    if (/[",\r\n]/.test(s)) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function buildCsv() {
    const header = ['id', 'datetime', 'store', 'type', 'importance', 'status', 'content'];
    const lines = [header.join(',')];
    entries.forEach(e => {
      lines.push([e.id, e.datetime, e.store, e.type, e.importance, e.status, e.content].map(csvEscape).join(','));
    });
    return '﻿' + lines.join('\r\n') + '\r\n';
  }

  function parseCsv(text) {
    // Strip BOM
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    let i = 0;
    const len = text.length;
    while (i < len) {
      const c = text[i];
      if (inQuotes) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQuotes = false; i++; continue;
        }
        field += c; i++; continue;
      } else {
        if (c === '"') { inQuotes = true; i++; continue; }
        if (c === ',') { row.push(field); field = ''; i++; continue; }
        if (c === '\r') { i++; continue; }
        if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
        field += c; i++; continue;
      }
    }
    if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
    return rows.filter(r => !(r.length === 1 && r[0] === ''));
  }

  async function handleCsvExport() {
    if (entries.length === 0) {
      showToast('データがありません');
      return;
    }
    const csv = buildCsv();
    const blob = new Blob([csv], { type: 'text/csv' });
    const filename = `気付き申し送り_backup_${sanitizeForFilename(currentArea)}_${formatYYYYMMDD(new Date())}.csv`;
    await saveExportFile(blob, filename, 'text/csv');
  }

  async function handleCsvImport(file) {
    const text = await file.text();
    const rows = parseCsv(text);
    if (rows.length <= 1) {
      showToast('復元できるデータがありませんでした');
      return;
    }
    const header = rows[0];
    const idIdx = header.indexOf('id');
    const dtIdx = header.indexOf('datetime');
    const storeIdx = header.indexOf('store');
    const typeIdx = header.indexOf('type');
    const impIdx = header.indexOf('importance');
    const statusIdx = header.indexOf('status');
    const contentIdx = header.indexOf('content');

    const existingIds = new Set(entries.map(e => e.id));
    let restored = 0;
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const id = r[idIdx];
      if (!id || existingIds.has(id)) continue;
      entries.push({
        id,
        datetime: r[dtIdx] || new Date().toISOString(),
        store: r[storeIdx] || '',
        type: r[typeIdx] || '',
        importance: r[impIdx] || '通常',
        status: r[statusIdx] || '',
        content: r[contentIdx] || '',
      });
      existingIds.add(id);
      restored++;
    }
    if (restored > 0) {
      await saveEntries();
    }
    renderTotalCount();
    showToast(`${restored}件を復元しました`);
  }

  function renderTotalCount() {
    document.getElementById('totalCount').textContent = `現在の総件数: ${entries.length}件`;
  }

  function initBackupTab() {
    document.getElementById('csvExportBtn').addEventListener('click', handleCsvExport);
    document.getElementById('csvImportInput').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      await handleCsvImport(file);
      e.target.value = '';
    });
  }

  // ---------- Save entry point: try Drive auto-upload first, then fall back to share/download ----------
  async function saveExportFile(blob, filename, mimeType) {
    const result = await driveSync.upload(blob, filename, mimeType, currentArea);
    if (result.ok) {
      const name = result.savedName || filename;
      if (result.fellBack) {
        showToast(`⚠ エリアフォルダを作れず「${result.folderName}」の直下に保存しました: ${name}`, 8000);
      } else {
        showToast(`「${result.folderName}」に保存しました: ${name}`, 6000);
      }
      return;
    }
    if (result.reason !== 'not-configured') {
      const why = {
        'auth-failed': 'Googleの認証に失敗(再ログインが必要)',
        'network-error': '通信に失敗',
        'upload-failed': 'Driveへの保存に失敗',
        'folder-gone': '保存先フォルダが見つからない/権限なし(連携を選び直してください)',
      }[result.reason] || 'Drive保存に失敗';
      showToast(`⚠ PC(Drive)には届いていません: ${why}。端末側に保存します`, 8000);
    }
    await shareOrDownload(blob, filename, mimeType);
  }

  async function refreshDriveStatus() {
    const statusEl = document.getElementById('driveStatus');
    const idEl = document.getElementById('driveFolderIdLabel');
    const connectBtn = document.getElementById('driveConnectBtn');
    const disconnectBtn = document.getElementById('driveDisconnectBtn');
    const folder = await driveSync.getFolderInfo();
    if (folder) {
      const base = driveSync.EXPECTED_BASE;
      const finalPath = folder.name === currentArea ? folder.name : `${folder.name} ＞ ${currentArea}(自動作成)`;
      statusEl.textContent = `保存先: ${finalPath}`
        + (folder.name === base || folder.name === currentArea ? '' : `\n⚠ 通常は「${base}」を選びます。PCに同期されない場所だと、出力してもPCに届きません。`);
      // 連携が切れたときの復旧キーになるので、フォルダIDは常に見える場所に出しておく。
      idEl.textContent = `復旧用ID(通常は不要): ${folder.id}`;
      idEl.style.display = 'block';
      connectBtn.textContent = '保存先フォルダを変更する';
      disconnectBtn.style.display = 'block';
      if (folder.restored) {
        showToast('連携情報が消えていたため、控えから自動復元しました');
      }
    } else {
      statusEl.textContent = `未連携です。「連携する」で選ぶのは「${driveSync.EXPECTED_BASE}」フォルダ(1つ上の階層)。「${currentArea}」などのエリアフォルダはアプリが自動で作ります。`;
      idEl.textContent = '';
      idEl.style.display = 'none';
      connectBtn.textContent = '保存先を選んで連携';
      disconnectBtn.style.display = 'none';
    }
  }

  const DRIVE_ID_ERRORS = {
    'invalid-id': 'フォルダIDの形式が正しくありません',
    'auth-failed': 'Googleの認証に失敗しました',
    'network-error': '通信に失敗しました。電波状況を確認してください',
    'no-access': 'このアプリで選んだことがないフォルダはIDでは使えません。上の「保存先を選んで連携」から選んでください',
    'not-a-folder': 'フォルダではありません。フォルダのIDを指定してください',
  };

  function initDriveTab() {
    document.getElementById('driveConnectBtn').addEventListener('click', async () => {
      try {
        const folder = await driveSync.connect(currentArea, async (msg) => window.confirm(msg));
        if (folder && folder.cancelled) showToast('連携を中止しました。選び直してください');
        else if (folder) showToast(`「${folder.name}」と連携しました`);
      } catch (e) {
        showToast('連携に失敗しました。もう一度お試しください');
      }
      await refreshDriveStatus();
    });
    document.getElementById('driveDisconnectBtn').addEventListener('click', async () => {
      if (!window.confirm('連携を解除します。出力はPC(Drive)に届かなくなり、再度「保存先を選んで連携」が必要です。解除しますか？')) return;
      await driveSync.disconnect();
      showToast('連携を解除しました');
      await refreshDriveStatus();
    });
    document.getElementById('driveFolderIdApplyBtn').addEventListener('click', async () => {
      const input = document.getElementById('driveFolderIdInput');
      const result = await driveSync.connectByFolderId(input.value);
      if (result.ok) {
        input.value = '';
        showToast(`「${result.folder.name}」と連携しました`);
      } else {
        showToast(DRIVE_ID_ERRORS[result.reason] || '連携に失敗しました');
      }
      await refreshDriveStatus();
    });
  }

  // ---------- Settings tab (エリア/店舗の手動編集) ----------
  // 編集中の内容は保存ボタンを押すまで settingsDraft 上でのみ扱い、
  // AREA_ORDER/AREA_STORES(実際に使われる構成)には反映しない。
  // 記録済みのentries(気付き・申し送り)はこの画面からは一切触らない。
  //
  // settingsDraft は [{ name, stores: [...] }, ...] という配列。
  // エリア名の文字列をキーにせず「配列内の位置」で操作することで、
  // エリア名を編集中(未保存)でも店舗の追加・削除ボタンが正しい対象に効くようにする。
  let settingsDraft = null;

  function draftFromLive() {
    return AREA_ORDER.map(a => ({ name: a, stores: [...(AREA_STORES[a] || [])] }));
  }

  function renderSettingsTab() {
    settingsDraft = draftFromLive();
    renderAreaCards();
  }

  // ボタン操作の直前に必ず呼び、その時点でDOMに入力されている内容を
  // settingsDraftへ丸ごと反映してから配列を操作する。
  function syncDraftFromDom() {
    if (!settingsDraft) return;
    const cards = document.querySelectorAll('#areaCardList .area-card');
    settingsDraft = [...cards].map(card => {
      const name = card.querySelector('.area-name-input').value.trim() || '(無名エリア)';
      const stores = [...card.querySelectorAll('.store-name-input')]
        .map(inp => inp.value.trim())
        .filter(s => s !== '');
      return { name, stores };
    });
  }

  function renderAreaCards() {
    const list = document.getElementById('areaCardList');
    list.innerHTML = '';

    if (settingsDraft.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'エリアがありません。「+ エリアを追加」から追加してください';
      list.appendChild(empty);
      return;
    }

    settingsDraft.forEach((areaObj, areaIdx) => {
      const card = document.createElement('div');
      card.className = 'area-card';

      // --- エリア名 + 並び替え/削除 ---
      const header = document.createElement('div');
      header.className = 'area-card-header';

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'area-name-input';
      nameInput.value = areaObj.name;
      header.appendChild(nameInput);

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'icon-btn';
      upBtn.textContent = '↑';
      upBtn.disabled = areaIdx === 0;
      upBtn.addEventListener('click', () => {
        syncDraftFromDom();
        if (areaIdx > 0) {
          [settingsDraft[areaIdx - 1], settingsDraft[areaIdx]] = [settingsDraft[areaIdx], settingsDraft[areaIdx - 1]];
        }
        renderAreaCards();
      });
      header.appendChild(upBtn);

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'icon-btn';
      downBtn.textContent = '↓';
      downBtn.disabled = areaIdx === settingsDraft.length - 1;
      downBtn.addEventListener('click', () => {
        syncDraftFromDom();
        if (areaIdx < settingsDraft.length - 1) {
          [settingsDraft[areaIdx + 1], settingsDraft[areaIdx]] = [settingsDraft[areaIdx], settingsDraft[areaIdx + 1]];
        }
        renderAreaCards();
      });
      header.appendChild(downBtn);

      const delAreaBtn = document.createElement('button');
      delAreaBtn.type = 'button';
      delAreaBtn.className = 'icon-btn danger';
      delAreaBtn.textContent = '削除';
      delAreaBtn.addEventListener('click', () => {
        if (!confirm(`「${areaObj.name}」エリアを削除しますか?(このエリアに含まれる店舗の過去の記録データは削除されません)`)) return;
        syncDraftFromDom();
        settingsDraft.splice(areaIdx, 1);
        renderAreaCards();
      });
      header.appendChild(delAreaBtn);

      card.appendChild(header);

      // --- 店舗一覧(1店舗ずつ追加・削除) ---
      const storesLabel = document.createElement('label');
      storesLabel.className = 'area-stores-label';
      storesLabel.textContent = '店舗';
      card.appendChild(storesLabel);

      const storeRowList = document.createElement('div');
      storeRowList.className = 'store-row-list';

      areaObj.stores.forEach((storeName, storeIdx) => {
        const row = document.createElement('div');
        row.className = 'store-row';

        const storeInput = document.createElement('input');
        storeInput.type = 'text';
        storeInput.className = 'store-name-input';
        storeInput.value = storeName;
        storeInput.placeholder = '店舗名';
        row.appendChild(storeInput);

        const delStoreBtn = document.createElement('button');
        delStoreBtn.type = 'button';
        delStoreBtn.className = 'icon-btn danger small';
        delStoreBtn.textContent = '×';
        delStoreBtn.title = `「${storeName || '(未入力)'}」を削除(閉店時など)`;
        delStoreBtn.addEventListener('click', () => {
          syncDraftFromDom();
          settingsDraft[areaIdx].stores.splice(storeIdx, 1);
          renderAreaCards();
        });
        row.appendChild(delStoreBtn);

        storeRowList.appendChild(row);
      });

      if (areaObj.stores.length === 0) {
        const emptyStores = document.createElement('div');
        emptyStores.className = 'hint';
        emptyStores.textContent = 'まだ店舗がありません。「+ 店舗を追加」から追加してください';
        storeRowList.appendChild(emptyStores);
      }

      card.appendChild(storeRowList);

      const addStoreBtn = document.createElement('button');
      addStoreBtn.type = 'button';
      addStoreBtn.className = 'btn-secondary small';
      addStoreBtn.textContent = '+ 店舗を追加(新店オープン時など)';
      addStoreBtn.addEventListener('click', () => {
        syncDraftFromDom();
        settingsDraft[areaIdx].stores.push('');
        renderAreaCards();
        const cardsNow = document.querySelectorAll('#areaCardList .area-card');
        const inputsNow = cardsNow[areaIdx].querySelectorAll('.store-name-input');
        const lastInput = inputsNow[inputsNow.length - 1];
        if (lastInput) lastInput.focus();
      });
      card.appendChild(addStoreBtn);

      list.appendChild(card);
    });
  }

  function initSettingsTab() {
    document.getElementById('addAreaBtn').addEventListener('click', () => {
      syncDraftFromDom();
      let n = 1;
      let name = '新しいエリア';
      while (settingsDraft.some(a => a.name === name)) { n++; name = `新しいエリア${n}`; }
      settingsDraft.push({ name, stores: [] });
      renderAreaCards();
    });

    document.getElementById('saveAreaConfigBtn').addEventListener('click', async () => {
      syncDraftFromDom();
      const names = settingsDraft.map(a => a.name);
      if (names.length === 0) {
        showToast('エリアを1つ以上登録してください');
        return;
      }
      const dup = names.find((n, i) => names.indexOf(n) !== i);
      if (dup) {
        showToast(`エリア名「${dup}」が重複しています`);
        return;
      }
      AREA_ORDER = [...names];
      AREA_STORES = {};
      settingsDraft.forEach(a => { AREA_STORES[a.name] = [...a.stores]; });
      await saveAreaConfig();
      const switchedTo = await applyAreaConfigChange();
      renderSettingsTab();
      showToast(switchedTo
        ? `エリア設定を保存しました(担当エリアを「${switchedTo}」に切替)`
        : 'エリア設定を保存しました');
    });

    document.getElementById('resetAreaConfigBtn').addEventListener('click', async () => {
      if (!confirm('エリア設定を初期状態に戻しますか?(記録済みの気付き・申し送りデータは削除されません)')) return;
      AREA_ORDER = [...DEFAULT_AREA_ORDER];
      AREA_STORES = JSON.parse(JSON.stringify(DEFAULT_AREA_STORES));
      await saveAreaConfig();
      const switchedTo = await applyAreaConfigChange();
      renderSettingsTab();
      showToast(switchedTo
        ? `エリア設定を初期状態に戻しました(担当エリアを「${switchedTo}」に切替)`
        : 'エリア設定を初期状態に戻しました');
    });
  }

  // ---------- Common save/share ----------
  async function shareOrDownload(blob, filename, mimeType) {
    try {
      if (navigator.share && navigator.canShare) {
        const file = new File([blob], filename, { type: mimeType });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file] });
          showToast('共有シートを開きました');
          return;
        }
      }
    } catch (err) {
      // AbortError = user cancelled the share sheet; treat as no-op, not a failure.
      if (err && err.name === 'AbortError') return;
    }

    try {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }, 1000);
    } catch (err) {
      showToast('保存に失敗しました。ブラウザで開いてお試しください');
    }
  }

  // ---------- Init ----------
  async function init() {
    initTabs();
    await requestPersistentStorage();
    await loadAreaConfig();
    await initAreaSelect();
    rebuildStoreSelects();
    initSegments();
    initListFilters();
    initExportTab();
    initBackupTab();
    initDriveTab();
    initSettingsTab();

    document.getElementById('submitBtn').addEventListener('click', handleSubmit);
    // 書きかけの文章は端末にも控える(アプリ切替中にOSが終了させても残す)
    const draftEl = document.getElementById('contentInput');
    try { const d = localStorage.getItem(DRAFT_KEY); if (d && !draftEl.value) { draftEl.value = d; showToast('書きかけの内容を復元しました'); } } catch (e) { /* 無視 */ }
    draftEl.addEventListener('input', () => saveDraft(draftEl.value));

    await loadEntries();
    entriesReady = true;
    renderList();
    renderTotalCount();
    await refreshDriveStatus();

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      const hadController = !!navigator.serviceWorker.controller;
      let reloading = false;
      // 新しいService Workerに切り替わったら自動で再読み込みして最新版にする。
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController || reloading) return;
        // 内容を入力している最中は再読込しない(書きかけの文章が消えるため)。記録し終えてから更新する
        const typing = document.getElementById('contentInput');
        if (typing && typing.value.trim()) {
          pendingReload = true;
          showToast('新しい版があります。記録し終えると自動で更新します', 4000);
          return;
        }
        reloading = true;
        window.location.reload();
      });
      navigator.serviceWorker.register('sw.js').then((reg) => {
        // ホーム画面から開きっぱなしでも、アプリに戻るたびに更新を確認する。
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') reg.update().catch(() => {});
        });
        const btn = document.getElementById('appUpdateBtn');
        if (btn) {
          btn.addEventListener('click', async () => {
            btn.disabled = true;
            try {
              await reg.update();
              const typingNow = document.getElementById('contentInput');
              if (typingNow && typingNow.value.trim()) {
                // 書きかけの文章があるときは読み直さない(記録し終えてから更新する)
                pendingReload = true;
                showToast('最新版を確認しました。記録し終えると自動で更新します', 4000);
                btn.disabled = false;
                return;
              }
              showToast('最新版を確認しました。更新があれば自動で再読み込みします');
              // 新版が無い場合でもキャッシュを避けて読み直す。
              setTimeout(() => { if (!reloading) window.location.reload(); }, 1500);
            } catch (e) {
              showToast('更新の確認に失敗しました。通信状況を確認してください');
              btn.disabled = false;
            }
          });
        }
      }).catch(() => {});
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
