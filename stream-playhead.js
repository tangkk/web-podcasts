(() => {
  const STREAM_KEY = 'web-podcasts:stream:v1';
  const FILTER_KEY = 'web-podcasts:stream-filter:v1';
  const PLAYHEAD_KEY = 'web-podcasts:stream-playhead:v1';
  const audio = document.querySelector('#audio');
  if (!audio) return;

  let lastSavedAt = 0;

  const normalize = value => String(value || '').toLocaleLowerCase().normalize('NFKC').trim();

  const readRawItems = () => {
    try {
      const value = JSON.parse(localStorage.getItem(STREAM_KEY) || '[]');
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  };

  const readFilter = () => localStorage.getItem(FILTER_KEY) || '';

  const streamVersion = () => {
    const source = JSON.stringify({
      items: readRawItems().map(item => [
        item?.key || '', item?.audio || '', Number(item?.durationSeconds) || 0, item?.title || ''
      ]),
      filter: readFilter()
    });
    let hash = 2166136261;
    for (let index = 0; index < source.length; index += 1) {
      hash ^= source.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return `v1-${(hash >>> 0).toString(16).padStart(8, '0')}`;
  };

  const readItems = () => {
    const value = readRawItems();
    const query = normalize(readFilter());
    return query ? value.filter(item => normalize(item?.title).includes(query)) : value;
  };

  const writePlayhead = playhead => {
    if (!playhead?.key || !Number.isFinite(playhead.offsetSeconds) || playhead.offsetSeconds < 0) return;
    localStorage.setItem(PLAYHEAD_KEY, JSON.stringify({
      streamVersion: streamVersion(),
      key: playhead.key,
      offsetSeconds: playhead.offsetSeconds
    }));
    lastSavedAt = Date.now();
    window.dispatchEvent(new CustomEvent('stream-playhead-change'));
  };

  const currentPlayhead = () => {
    const mode = audio.dataset.playlistMode;
    if (mode !== 'ios-hls' && mode !== 'desktop-sequential' && mode !== 'stream-single') return null;
    const items = readItems();
    if (!items.length || !Number.isFinite(audio.currentTime) || audio.currentTime < 0) return null;

    if (mode === 'desktop-sequential' || mode === 'stream-single') {
      const src = audio.currentSrc || audio.src || '';
      const item = items.find(candidate => candidate.audio === src) || items.find(candidate => {
        try { return new URL(candidate.audio, location.href).href === src; } catch { return false; }
      });
      if (!item?.key) return null;
      return {key:item.key, offsetSeconds:audio.currentTime};
    }

    let remaining = audio.currentTime;
    for (const item of items) {
      const duration = Number(item?.durationSeconds);
      if (!Number.isFinite(duration) || duration <= 0) continue;
      if (remaining < duration) return {key:item.key, offsetSeconds:remaining};
      remaining -= duration;
    }
    const last = items[items.length - 1];
    if (!last?.key) return null;
    return {key:last.key, offsetSeconds:Math.max(0, Number(last.durationSeconds) || 0)};
  };

  const saveNow = () => {
    const playhead = currentPlayhead();
    if (playhead) writePlayhead(playhead);
  };

  audio.addEventListener('timeupdate', () => {
    if (Date.now() - lastSavedAt < 10000) return;
    saveNow();
  });
  audio.addEventListener('pause', saveNow);
  audio.addEventListener('ended', saveNow);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) saveNow();
  });
  window.addEventListener('pagehide', saveNow);
  window.addEventListener('web-podcasts:save-direct-playhead', saveNow);
})();
