(() => {
  const host = 'https://media.tangkk-x2o.com';
  if (location.origin !== host) return;

  const audio = document.querySelector('#audio');
  const player = document.querySelector('#player');
  const directory = document.querySelector('#directory');
  const storagePrefix = 'web-podcasts:';
  const queueKey = storagePrefix + 'stream:v1';
  const filterKey = storagePrefix + 'stream-filter:v1';
  const playheadKey = storagePrefix + 'stream-playhead:v1';
  const snapshotKey = storagePrefix + 'v1-stream-snapshot:v1';
  const deviceKey = storagePrefix + 'v1-stream-device';
  const deviceId = localStorage.getItem(deviceKey) || crypto.randomUUID();
  localStorage.setItem(deviceKey, deviceId);
  let preference = localStorage.getItem(storagePrefix + 'stream-source') || 'direct';
  let active = null;
  let starting = false;
  let pollTimer;
  let message = '';
  const writeText = (element, text) => {
    if (element.textContent !== text) element.textContent = text;
  };
  const inV1 = () => audio.dataset.playlistMode === 'v1-progressive';

  function read(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; }
    catch { return fallback; }
  }

  function queue() {
    const all = read(queueKey, []);
    const filter = localStorage.getItem(filterKey) || '';
    const normalize = value => String(value || '').normalize('NFKC').toLocaleLowerCase().trim();
    const versionData = JSON.stringify({items:all.map(item =>
      [item.key || '', item.audio || '', Number(item.durationSeconds) || 0, item.title || '']),filter});
    let hash = 2166136261;
    for (let i = 0; i < versionData.length; i++) {
      hash = Math.imul(hash ^ versionData.charCodeAt(i), 16777619);
    }
    const shown = all.filter(item => normalize(item.title).includes(normalize(filter)));
    const items = shown.filter(item => item.key && /^https:\/\//.test(item.audio || '') &&
      Number(item.durationSeconds) > 0 && Number(item.durationSeconds) <= 43200).slice(0, 100);
    return {items, version:'v1-' + (hash >>> 0).toString(16).padStart(8, '0'), omitted:shown.length - items.length};
  }

  async function api(path, payload) {
    const response = await fetch(path, payload ? {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)
    } : {cache:'no-store'});
    if (response.redirected || response.status === 401) throw Error('登入已過期，請重新登入 media。');
    const data = await response.json();
    if (!response.ok) throw Object.assign(Error(data.error || 'V1 請求失敗'), {status:response.status});
    return data;
  }

  function position(session = active) {
    if (!session?.snapshot.items.length) return null;
    if (session.target) return session.target;
    const time = audio.currentTime || 0;
    let index = 0;
    while (index + 1 < session.starts.length && time >= session.starts[index + 1]) index++;
    return {key:session.snapshot.items[index].key, offsetSeconds:Math.max(0, time - session.starts[index])};
  }

  function savePosition() {
    if (!active || !inV1()) return;
    const point = position();
    if (!point) return;
    active.snapshot.position = point;
    localStorage.setItem(snapshotKey, JSON.stringify(active.snapshot));
    const {version} = queue();
    if (version === active.snapshot.version) {
      localStorage.setItem(playheadKey, JSON.stringify({...point, streamVersion:version}));
      window.dispatchEvent(new Event('stream-playhead-change'));
    }
  }

  function timeFor(session, point) {
    const index = session.snapshot.items.findIndex(item => item.key === point.key);
    return index >= 0 && index < session.starts.length
      ? session.starts[index] + Math.max(0, point.offsetSeconds || 0) : null;
  }

  function clock(seconds) {
    const whole = Math.floor(Math.max(0, seconds || 0));
    return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0');
  }

  function render() {
    const area = document.querySelector('.v1-stream-tools');
    if (area) {
      area.hidden = false;
      area.querySelector('select').value = preference;
      const v1 = preference === 'v1';
      const snapshot = active?.snapshot || read(snapshotKey, null);
      const changed = snapshot && snapshot.version !== queue().version;
      writeText(area.querySelector('[data-v1-info]'), v1 ? message : '');
      area.querySelector('[data-v1-action="apply"]').hidden = !v1 || !changed;
      const control = area.querySelector('[data-v1-action="download"]');
      const job = active?.job;
      const suspended = job?.status === 'paused';
      control.hidden = !v1 || !job?.canControlDownload ||
        !['downloading','preparing','paused'].includes(job.status);
      control.disabled = starting;
      control.textContent = suspended ? '繼續下載' : '暫停下載';
      area.querySelector('[data-v1-action="retry"]').hidden = !v1 || starting ||
        !active?.failed;
      for (const row of directory.querySelectorAll('.stream-row[data-queue-key]')) {
        const badge = row.querySelector('.v1-stream-badge');
        const index = active?.snapshot.items.findIndex(item => item.key === row.dataset.queueKey) ?? -1;
        if (!badge) continue;
        badge.hidden = !v1 || index < 0;
        if (badge.hidden) continue;
        const end = active.starts[index + 1];
        const cached = job?.status === 'completed' || Number.isFinite(end);
        const failed = active.failed && index === (job?.podcastEpisode ?? active.starts.length - 1);
        badge.textContent = cached ? '已快取' : failed ? '下載失敗' :
          index === job?.podcastEpisode && suspended ? '下載已暫停' :
          index === job?.podcastEpisode && job?.status === 'downloading' ? '下載中' : '等待中';
      }
    }
    if (!inV1() || !active) return;
    const itemIndex = active.snapshot.items.findIndex(item => item.key === position()?.key);
    const item = active.snapshot.items[itemIndex];
    if (!item) return;
    if (active.displayed !== item.key) {
      if (active.displayed && !audio.paused) window.dispatchEvent(new Event('web-podcasts:v1-chapter-change'));
      active.displayed = item.key;
      document.querySelector('#nowShow').textContent = item.showName || '流';
      document.querySelector('#nowTitle').textContent = item.title;
      const artwork = document.querySelector('#playerArtwork');
      artwork.src = item.artwork || './favicon.svg';
      if (typeof state !== 'undefined') state.current = {showId:item.showId, episodeId:item.episodeId};
      if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({
        title:item.title, artist:item.showName || '', artwork:item.artwork ? [{src:item.artwork}] : []
      });
    }
    const start = active.starts[itemIndex] || 0;
    const duration = Math.max(1,(active.starts[itemIndex + 1] ?? (
      active.job?.status === 'completed' ? active.downloaded : start + Number(item.durationSeconds))) - start);
    const elapsed = position().offsetSeconds;
    document.querySelector('#currentTime').textContent = clock(elapsed);
    document.querySelector('#duration').textContent = clock(duration);
    const seek = document.querySelector('#seekControl');
    seek.value = String(Math.min(100, 100 * elapsed / duration));
    seek.style.setProperty('--v1-ready', Math.max(0, Math.min(100, 100 * (active.downloaded - start) / duration)) + '%');
    const bottom = document.querySelector('#v1-player-status');
    bottom.hidden = false;
    writeText(bottom, message);
  }

  function setMessage(text) {
    message = text;
    render();
  }

  function stopPlayback() {
    if (!inV1()) return;
    savePosition();
    clearTimeout(pollTimer);
    delete audio.dataset.playlistMode;
    player.classList.remove('v1-stream-player');
    document.querySelector('#v1-player-status').hidden = true;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    if ('mediaSession' in navigator) {
      navigator.mediaSession.setActionHandler('seekbackward', detail => { audio.currentTime = Math.max(0, audio.currentTime - (detail.seekOffset || 15)); });
      navigator.mediaSession.setActionHandler('seekforward', detail => { audio.currentTime = Math.min(audio.duration || Infinity, audio.currentTime + (detail.seekOffset || 30)); });
    }
    active = null;
    render();
  }

  async function loadAudio(session, reconnect = false) {
    if (active !== session || !session.wantsPlay || !session.mediaId || session.downloaded < 0.3) return;
    let requested = session.target ? timeFor(session, session.target) : 0;
    if (requested !== null && session.job?.status === 'completed') requested = Math.min(requested, session.downloaded - 0.3);
    if (requested === null || requested > session.downloaded - 0.25) return;
    const source = '/player-api/media-stream?mediaId=' + encodeURIComponent(session.mediaId);
    if (!session.attached || reconnect) {
      session.attached = true;
      session.recoverAt = session.downloaded;
      audio.src = source + (reconnect ? '&snapshot=' + Date.now() : '');
      audio.load();
    }
    if (session.target && !audio.readyState) return;
    if (session.target) {
      try { audio.currentTime = requested; }
      catch { return; }
      session.target = null;
    }
    try { await audio.play(); }
    catch (error) {
      if (active === session && error.name === 'NotAllowedError') {
        session.wantsPlay = false;
        setMessage('音訊已就緒，請點播放。');
      }
    }
  }

  async function submit(session) {
    const result = await api('/player-api/download', {
      url:session.snapshot.url, streamable:true, podcastStream:true, deviceId, deviceName:'Web Podcasts'
    });
    if (active !== session) return;
    session.id = result.id;
    session.mediaId = result.mediaId;
    await applyStatus(session, result);
  }

  async function applyStatus(session, job) {
    if (active !== session) return;
    session.job = job;
    session.downloaded = Math.max(session.downloaded, Number(job.secondsDownloaded) || 0);
    if (Array.isArray(job.podcastChapterStarts)) session.starts = job.podcastChapterStarts;
    if (job.status === 'completed' && session.starts.length !== session.snapshot.items.length) {
      const chapterData = await api('/player-api/media-chapters?mediaId=' + encodeURIComponent(session.mediaId));
      if (active !== session) return;
      session.starts = [0, ...chapterData.seekPointsSeconds];
    }
    session.failed = ['failed','cancelled'].includes(job.status);
    setMessage(session.failed ? 'V1 下載失敗。可以重試或切回直連。' :
      job.status === 'paused' ? '下載已暫停 · 可播放已快取內容' :
      job.status === 'completed' ? '已快取 · ' + clock(session.downloaded) :
      session.downloaded > 0 ? 'V1 已快取 ' + clock(session.downloaded) : '正在 V1 準備音訊…');
    if (session.snapshot.omitted) {
      message += ' · ' + session.snapshot.omitted + ' 集不提供 V1 下載';
      render();
    }
    if (!session.attached || session.target || (session.recover && (
      session.downloaded > session.recoverAt + 0.5 || job.status === 'completed'))) {
      const reconnect = session.recover && session.attached;
      if (reconnect) session.recover = false;
      void loadAudio(session, reconnect);
    }
  }

  async function poll(session) {
    if (active !== session) return;
    try {
      const job = await api('/player-api/download-status?id=' + encodeURIComponent(session.id) +
        '&deviceId=' + encodeURIComponent(deviceId));
      await applyStatus(session, job);
    } catch (error) {
      if (active !== session) return;
      if (error.status === 404 && !session.restarted) {
        session.restarted = true;
        try { await submit(session); }
        catch (failure) { session.failed = true; setMessage(failure.message); }
      } else {
        setMessage(error.message);
        if (!error.status || error.status >= 500) {
          pollTimer = setTimeout(() => poll(session), 3000);
          return;
        }
        session.failed = true;
      }
    }
    if (active === session && !session.failed && session.job?.status !== 'completed') {
      pollTimer = setTimeout(() => poll(session), 1200);
    }
  }

  async function start(key = null, replace = false) {
    if (starting) return;
    starting = true;
    const previousMode = preference;
    try {
      const selection = queue();
      const previous = active;
      const saved = read(snapshotKey, null);
      let snapshot = !replace && (previous?.snapshot || saved);
      let target = snapshot?.position;
      if (['ios-hls','desktop-sequential','stream-single'].includes(audio.dataset.playlistMode)) {
        window.dispatchEvent(new Event('web-podcasts:save-direct-playhead'));
      }
      const head = read(playheadKey, null);
      if ((replace || !target || !inV1()) && head?.streamVersion === selection.version &&
          (!snapshot || snapshot.version === selection.version)) target = head;
      if (key) target = {key, offsetSeconds:0};
      const index = snapshot?.items?.findIndex(item => item.key === target?.key) ?? -1;
      if (snapshot && key && (index < 0 || (previous && (index >= previous.starts.length ||
            previous.starts[index] > previous.downloaded - 0.25)))) snapshot = null;
      if (!snapshot) {
        const index = selection.items.findIndex(item => item.key === target?.key);
        const items = index > 0 ? selection.items.slice(index) : selection.items;
        if (!items.length) throw Error('這個流沒有可下載的 HTTPS 音訊與有效時長。');
        if (previous?.job?.canControlDownload && ['queued','preparing','downloading'].includes(previous.job.status)) {
          await api('/player-api/download-cancel', {id:previous.id, deviceId});
        }
        setMessage('正在準備 V1 隊列…');
        const source = await api('/api/playlist', {items:items.map(item => ({
          audio:item.audio, title:item.title, durationSeconds:Number(item.durationSeconds), showName:item.showName
        }))});
        snapshot = {items,version:selection.version,url:source.url,position:target,omitted:selection.omitted};
        localStorage.setItem(snapshotKey, JSON.stringify(snapshot));
      }
      if (!snapshot.items.some(item => item.key === target?.key)) target = null;
      if (previous && snapshot === previous.snapshot && !previous.failed) {
        previous.wantsPlay = true;
        previous.target = target;
        await loadAudio(previous);
        return;
      }
      if (preference !== previousMode) return;
      stopPlayback();
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      audio.dataset.playlistMode = 'v1-progressive';
      delete audio.dataset.streamHls;
      player.hidden = false;
      player.classList.add('v1-stream-player');
      const session = {snapshot,target,starts:[0],downloaded:0,wantsPlay:true,recoverAt:0};
      active = session;
      if ('mediaSession' in navigator) {
        navigator.mediaSession.setActionHandler('seekbackward', detail => seek(audio.currentTime - (detail.seekOffset || 15)));
        navigator.mediaSession.setActionHandler('seekforward', detail => seek(audio.currentTime + (detail.seekOffset || 30)));
      }
      localStorage.setItem(snapshotKey, JSON.stringify(snapshot));
      setMessage('正在 V1 準備音訊…');
      await submit(session);
      if (active === session && session.job?.status !== 'completed') void poll(session);
    } catch (error) {
      if (active) active.failed = true;
      setMessage(error.message);
    } finally {
      starting = false;
      render();
    }
  }

  function togglePlayback() {
    if (starting) return;
    if (!active || active.failed) { void start(); return; }
    if (!audio.paused) {
      active.wantsPlay = false;
      audio.pause();
    } else {
      active.wantsPlay = true;
      void loadAudio(active, active.recover);
    }
  }

  function seek(seconds) {
    if (!active?.attached) return;
    if (seconds > active.downloaded - 0.25) {
      setMessage('這個位置尚未下載。');
      return;
    }
    try { audio.currentTime = Math.max(0, seconds); }
    catch { setMessage('音訊尚未就緒。'); }
    render();
  }

  function useDirect() {
    const point = position();
    const snapshot = active?.snapshot;
    stopPlayback();
    if (point && snapshot) {
      window.dispatchEvent(new CustomEvent('web-podcasts:v1-to-direct', {detail:{
        ...point,items:snapshot.items,version:snapshot.version
      }}));
    }
  }

  window.addEventListener('change', event => {
    if (event.target.id !== 'v1-stream-source') return;
    preference = event.target.value;
    localStorage.setItem(storagePrefix + 'stream-source', preference);
    if (preference === 'direct' && inV1()) useDirect();
    setMessage(preference === 'v1' ? '按播放開始由 V1 下載。' : '');
  }, true);

  window.addEventListener('click', event => {
    const target = event.target.closest?.('button');
    if (!target) return;
    if (inV1() && target.matches('.play-card,#closePlayer')) {
      stopPlayback();
      if (typeof state !== 'undefined') state.current = null;
      return;
    }
    if (preference === 'v1' && target.matches('#streamStart,.stream-episode-play') && !target.disabled) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const row = target.closest('[data-queue-key]');
      if (row) void start(row.dataset.queueKey);
      else togglePlayback();
      return;
    }
    if (inV1() && target.matches('#playToggle,#skipBack,#skipForward')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (target.id === 'playToggle') togglePlayback();
      else seek(audio.currentTime + (target.id === 'skipBack' ? -15 : 30));
      return;
    }
    const action = target.dataset.v1Action;
    if (action === 'apply') void start(null, true);
    if (action === 'retry') void start();
    if (action === 'download' && active) {
      const session = active;
      const resume = session.job.status === 'paused';
      starting = true;
      render();
      void api('/player-api/download-' + (resume ? 'resume' : 'cancel'), {
        id:session.id, mediaId:session.mediaId, deviceId
      }).catch(error => setMessage(error.message)).finally(() => { starting = false; render(); });
    }
  }, true);

  window.addEventListener('input', event => {
    if (!inV1() || event.target.id !== 'seekControl') return;
    event.stopImmediatePropagation();
    const point = position();
    const index = active.snapshot.items.findIndex(item => item.key === point?.key);
    const start = active.starts[index] || 0;
    const item = active.snapshot.items[index];
    if (!item) return;
    const end = active.starts[index + 1] ?? (
      active.job?.status === 'completed' ? active.downloaded : start + Number(item.durationSeconds));
    const duration = end - start;
    seek(start + duration * Number(event.target.value) / 100);
  }, true);

  let lastSaved = 0;
  audio.addEventListener('timeupdate', () => {
    if (!inV1()) return;
    render();
    if (Date.now() - lastSaved >= 5000) {
      savePosition();
      lastSaved = Date.now();
    }
  });
  audio.addEventListener('seeked', savePosition);
  audio.addEventListener('pause', () => {
    if (inV1() && active && !audio.ended && audio.readyState) active.wantsPlay = false;
    savePosition();
  });
  audio.addEventListener('canplay', () => { if (inV1() && active?.wantsPlay) void loadAudio(active); });
  for (const type of ['ended','error']) audio.addEventListener(type, () => {
    if (!inV1() || !active || !active.wantsPlay) return;
    if (type === 'ended' && active.job?.status === 'completed' && audio.currentTime >= active.downloaded - 0.5) {
      active.wantsPlay = false;
      savePosition();
      return;
    }
    active.target = position();
    active.recover = true;
    if (active.job?.status === 'completed') setMessage('音訊連線已中斷，請點播放重試。');
    else setMessage('等待 V1 準備下一段音訊…');
  });
  window.addEventListener('pagehide', savePosition);
  document.addEventListener('visibilitychange', () => { if (document.hidden) savePosition(); });
  for (const type of ['stream-change','stream-filter-change']) window.addEventListener(type, () => requestAnimationFrame(render));
  new MutationObserver(records => {
    if (records.some(record => [...record.addedNodes].some(node => node.nodeType === 1 &&
      (node.matches?.('.stream-view') || node.querySelector?.('.v1-stream-tools'))))) render();
  }).observe(directory, {childList:true,subtree:true});
  render();
})();
