(function () {
  "use strict";

  const VERSION = "20261021-qq-search-8-20261208-1";
  if (window.__smallJiaGDStudioProviderVersion === VERSION) return;
  window.__smallJiaGDStudioProviderVersion = VERSION;

  const DIRECT_API = "https://music-api.gdstudio.xyz/api.php";
  const PROXY_API = "https://smalljia-music-proxy-small-jias-projects.vercel.app/api/music";
  const MEDIA_PROXY = "https://music-proxy.gdstudio.org/";
  const CURRENT_BASE = "https://music.gdstudio.xyz/";
  const SEARCH_SOURCES = ["netease", "kuwo"];
  const GD_SOURCES = new Set(["netease", "kuwo", "tencent", "migu", "joox", "tidal", "qobuz", "ytmusic", "deezer", "spotify"]);
  const FETCH_TIMEOUT = 10000;
  const COVER_CONCURRENCY = 6;
  const FALLBACK_COVER = "/img/favicon.ico";

  const artistText = value => {
    if (Array.isArray(value)) return value.map(item => (typeof item === "string" ? item : item?.name || "")).filter(Boolean).join(" / ") || "未知歌手";
    if (value && typeof value === "object") return value.name || value.artist || "未知歌手";
    return value || "未知歌手";
  };

  const buildUrl = (base, params) => {
    const url = new URL(base);
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
    });
    return url.toString();
  };

  const requestAt = async (base, params, timeoutMs = FETCH_TIMEOUT) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(buildUrl(base, params), {
        signal: controller.signal,
        credentials: "omit",
        cache: "no-store",
        headers: { Accept: "application/json, text/plain, */*" },
      });
      if (!response.ok) throw new Error(`${base === DIRECT_API ? "GD direct" : "GD proxy"} HTTP ${response.status}`);
      const text = await response.text();
      try { return JSON.parse(text); } catch (_) { return text; }
    } finally {
      clearTimeout(timer);
    }
  };

  const requestGD = async params => {
    const source = String(params?.source || "netease").toLowerCase();
    if (source === "tencent") {
      // Send QQ searches, streaming URLs, lyrics and covers directly to the
      // working Supabase endpoint instead of relying on window.fetch rewrites.
      const payload = await requestAt(QQ_SEARCH_API, params, params?.types === "url" ? 15000 : FETCH_TIMEOUT);
      if (payload?.error) throw new Error(`QQ Music API: ${payload.error}`);
      return { payload, route: "supabase-tencent" };
    }
    const proxyFirst = source === "tencent" || (source === "kuwo" && params?.types === "url");
    const routes = proxyFirst
      ? [[PROXY_API, "proxy"], [DIRECT_API, "direct"]]
      : [[DIRECT_API, "direct"], [PROXY_API, "proxy"]];
    let firstError = null;

    for (const [base, route] of routes) {
      try {
        return { payload: await requestAt(base, params), route };
      } catch (error) {
        if (!firstError) firstError = error;
        console.warn(`SmallJia Music: GD-Studio ${route} request failed`, error);
      }
    }

    const error = new Error("GD-Studio direct and proxy unavailable");
    error.cause = firstError;
    throw error;
  };

  const extractUrl = payload => {
    if (!payload) return "";
    if (typeof payload === "string") {
      const value = payload.trim().replace(/^"|"$/g, "");
      return /^https?:\/\//i.test(value) ? value : "";
    }
    if (Array.isArray(payload)) {
      for (const item of payload) {
        const value = extractUrl(item);
        if (value) return value;
      }
      return "";
    }
    if (typeof payload === "object") {
      for (const key of ["url", "play_url", "playUrl", "data"]) {
        if (payload[key] !== undefined) {
          const value = extractUrl(payload[key]);
          if (value) return value;
        }
      }
    }
    return "";
  };

  const extractLyric = payload => {
    if (!payload) return "";
    if (typeof payload === "string") return payload;
    if (Array.isArray(payload)) {
      for (const item of payload) {
        const value = extractLyric(item);
        if (value) return value;
      }
      return "";
    }
    if (typeof payload === "object") {
      const original = payload.lyric || payload.lrc || payload.data?.lyric || payload.data?.lrc || "";
      return typeof original === "string" ? original : "";
    }
    return "";
  };

  const normalizeMediaUrl = value => {
    if (typeof value !== "string") return "";
    const url = value.trim();
    if (!/^https?:\/\//i.test(url)) return "";
    return url.replace(/^http:\/\//i, "https://");
  };

  const directImage = value => normalizeMediaUrl(value);

  const buildAudioCandidates = (value, source) => {
    let url = String(value || "").trim();
    if (!url) return [];
    try {
      if (!/^https?:\/\//i.test(url)) url = new URL(url, CURRENT_BASE).toString();
    } catch (_) {
      return [];
    }
    if (!/^https?:\/\//i.test(url)) return [];

    const needsProxyFallback = source === "kuwo" || source === "tencent";
    const proxyUrl = `${MEDIA_PROXY}${url}`;
    if (url.startsWith("http://")) return needsProxyFallback ? [proxyUrl] : [];
    return needsProxyFallback ? [url, proxyUrl] : [url];
  };

  const normalizeSearchSong = (song, index) => {
    const source = String(song.source || "netease").toLowerCase();
    const id = String(song.id || song.url_id || song.urlId || "");
    const urlId = String(song.url_id || song.urlId || id);
    const lyricId = String(song.lyric_id || song.lyricId || id);
    const picId = String(song.pic_id || song.picId || id);
    const artist = artistText(song.artist || song.artists || song.author || song.singer);
    const albumValue = song.album;
    const album = typeof albumValue === "string" ? albumValue : albumValue?.name || song.albumName || "";
    const cover = directImage(song.pic || song.cover || song.picUrl || song.albumPic || "");
    return {
      id,
      server: source,
      source,
      name: song.name || song.title || "未知歌曲",
      artist,
      album,
      cover,
      url: "",
      lrc: "",
      key: id ? `${source}:${id}` : `${song.name || "未知歌曲"}::${artist}`.toLowerCase(),
      index,
      __gdStudio: { source, urlId, lyricId, picId },
    };
  };

  const normalizeSearchPayload = payload => {
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload?.data)) return payload.data;
    if (Array.isArray(payload?.result)) return payload.result;
    return [];
  };

  const dedupeTracks = tracks => {
    const seen = new Set();
    return tracks.filter(track => {
      if (seen.has(track.key)) return false;
      seen.add(track.key);
      return true;
    }).map((track, index) => ({ ...track, index }));
  };

  const QQ_SEARCH_API = "https://yluidpgnvfurcomnexjr.supabase.co/functions/v1/music-proxy";

  const search = async keyword => {
    const payload = await requestAt(QQ_SEARCH_API, {
      types: "search",
      source: "tencent",
      name: keyword,
      count: 30,
      pages: 1,
    });
    const list = normalizeSearchPayload(payload);
    if (!list.length) {
      if (payload?.error) throw new Error(`QQ search: ${payload.error}`);
      return [];
    }
    return dedupeTracks(list.map((song, index) =>
      normalizeSearchSong({ ...song, source: "tencent" }, index)
    )).slice(0, 30);
  };

  const AUDIO_URL_CACHE_MS = 90 * 1000;
  const audioUrlCache = new Map();
  const audioUrlInflight = new Map();
  const resolveAudio = async track => {
    const source = String(track?.__gdStudio?.source || track?.server || track?.source || "netease").toLowerCase();
    const id = String(track?.__gdStudio?.urlId || track?.id || "");
    if (!id || !GD_SOURCES.has(source)) return { url: "", candidates: [] };
    const key = `${source}:${id}`;
    const cached = audioUrlCache.get(key);
    if (cached && cached.expires > Date.now()) return { ...cached.value, candidates: cached.value.candidates.slice() };
    if (audioUrlInflight.has(key)) return audioUrlInflight.get(key);

    const job = (async () => {
      // For QQ, 999 is a working quality selector. Avoid repeatedly trying
      // six variants on every click when this source is unavailable.
      const rates = source === "tencent" ? [999, 320] : [999, 740, 320, 192, 128];
      for (const br of rates) {
        try {
          const { payload } = await requestGD({ types: "url", source, id, br });
          const candidates = buildAudioCandidates(extractUrl(payload), source);
          if (candidates.length) {
            const value = { url: candidates[0], candidates };
            audioUrlCache.set(key, { expires: Date.now() + AUDIO_URL_CACHE_MS, value });
            return { ...value, candidates: candidates.slice() };
          }
        } catch (error) {
          console.warn(`SmallJia Music: audio ${source}/${br} failed`, error);
        }
      }
      return { url: "", candidates: [] };
    })();
    audioUrlInflight.set(key, job);
    try { return await job; }
    finally { audioUrlInflight.delete(key); }
  };

  const resolveLyric = async track => {
    const source = String(track?.__gdStudio?.source || track?.server || track?.source || "netease").toLowerCase();
    const id = String(track?.__gdStudio?.lyricId || track?.id || "");
    if (!id || !GD_SOURCES.has(source)) return "";
    try {
      const { payload } = await requestGD({ types: "lyric", source, id });
      return extractLyric(payload);
    } catch (_) {
      return "";
    }
  };

  const resolveCover = async track => {
    if (directImage(track?.cover)) return directImage(track.cover);
    const source = String(track?.__gdStudio?.source || track?.server || track?.source || "netease").toLowerCase();
    const id = String(track?.__gdStudio?.picId || track?.id || "");
    if (!id || !GD_SOURCES.has(source)) return "";
    try {
      const { payload } = await requestGD({ types: "pic", source, id, size: 500 });
      return normalizeMediaUrl(extractUrl(payload));
    } catch (_) {
      return "";
    }
  };

  const hydrateSearchCovers = async tracks => {
    const pending = tracks.filter(track => !directImage(track.cover) && track?.__gdStudio?.picId);
    if (!pending.length) return tracks;
    let cursor = 0;
    const worker = async () => {
      while (cursor < pending.length) {
        const track = pending[cursor++];
        try {
          const cover = await resolveCover(track);
          if (cover) track.cover = cover;
        } catch (_) {}
      }
    };
    const workers = Array.from({ length: Math.min(COVER_CONCURRENCY, pending.length) }, () => worker());
    await Promise.all(workers);
    return tracks;
  };

  // Only the audio URL is on the critical path to first sound.
  // Lyrics and artwork are loaded after playback has been initiated.
  const resolveTrack = async track => {
    const audio = await resolveAudio(track);
    return {
      ...track,
      url: audio.url,
      __audioCandidates: audio.candidates,
      lrc: track.lrc || "",
      cover: track.cover || FALLBACK_COVER,
    };
  };

  const hydratePlayingMetadata = (app, resolved) => {
    const key = resolved.key;
    Promise.allSettled([resolveLyric(resolved), resolveCover(resolved)]).then(results => {
      if (app.destroyed || app.currentTrack?.key !== key) return;
      const lyric = results[0].status === "fulfilled" ? results[0].value : "";
      const cover = results[1].status === "fulfilled" ? results[1].value : "";
      if (lyric) app.currentTrack.lrc = lyric;
      if (cover) app.currentTrack.cover = cover;
      if (lyric) app.loadLyrics(app.currentTrack);
      if (cover) app.updateCurrentUi();
    });
  };

  const patch = app => {
    if (!app || app.__gdStudioPatched || typeof app.renderTrackList !== "function") return false;
    app.__gdStudioPatched = true;

    const originalSelectIndex = app.selectIndex.bind(app);
    const originalPlayTrack = app.playTrack.bind(app);
    const originalSetSourceState = app.setSourceState.bind(app);
    let selectToken = 0;
    let playToken = 0;

    app.setSourceState = function (state, routeLabel) {
      originalSetSourceState(state, routeLabel);
      if (state !== "ready") return;
      const text = this.dom?.sourceChip?.querySelector("span:last-child");
      if (text) text.textContent = "QQ 音乐搜索 · Supabase 备用";
    };

    app.search = async function (rawQuery) {
      const query = String(rawQuery || "").trim();
      if (!query) return this.setSearchStatus("请输入歌曲名或歌手名");
      const seq = ++this.searchSeq;
      this.switchView("search");
      this.setSearchStatus(`正在通过 QQ 音乐搜索“${query}”…`);
      this.renderTrackList(this.dom.searchResults, []);
      try {
        const list = await search(query);
        if (seq !== this.searchSeq || this.destroyed) return;
        this.searchResults = list;
        this.renderTrackList(this.dom.searchResults, list);
        this.setSourceState("ready", "QQ 音乐");
        this.setSearchStatus(list.length ? `找到 ${list.length} 个 QQ 音乐结果，点击即可播放` : `QQ 音乐没有找到“${query}”`);
        // Artwork must not delay displaying or playing the search results.
        if (list.length) {
          hydrateSearchCovers(list).then(() => {
            if (seq !== this.searchSeq || this.destroyed) return;
            this.renderTrackList(this.dom.searchResults, list);
          }).catch(error => console.warn("SmallJia Music: cover hydration failed", error));
        }
      } catch (error) {
        console.warn("SmallJia Music: GD-Studio search failed", error);
        if (seq !== this.searchSeq || this.destroyed) return;
        this.searchResults = [];
        this.renderTrackList(this.dom.searchResults, []);
        this.setSearchStatus("QQ 音乐搜索暂时不可用，请稍后再试");
        this.showToast("QQ 音乐搜索接口暂时不可用");
      }
    };

    app.playTrack = async function (track) {
      if (!track) return;
      const source = String(track.server || track.source || "netease").toLowerCase();
      if (!track.id || !GD_SOURCES.has(source)) {
        this.switchView("home");
        return originalPlayTrack(track);
      }
      const token = ++playToken;
      ++selectToken;
      this.showToast(`正在准备：${track.name}`);
      const resolved = await resolveTrack(track);
      if (token !== playToken || this.destroyed) return;
      if (!resolved.url) {
        this.showToast("暂时无法获取播放地址，请尝试其他版本或稍后重试");
        return;
      }
      const index = this.queue.findIndex(item => item.key === resolved.key);
      if (index >= 0) Object.assign(this.queue[index], resolved);
      this.switchView("home");
      // Start optional metadata without waiting for the base player promise.
      const playResult = originalPlayTrack(resolved);
      hydratePlayingMetadata(this, resolved);
      const result = await playResult;
      return result;
    };

    app.selectIndex = async function (index, autoplay = true, restorePosition = false) {
      if (!this.queue?.length) return;
      const token = ++selectToken;
      ++playToken;
      const normalizedIndex = ((index % this.queue.length) + this.queue.length) % this.queue.length;
      const baseTrack = this.queue[normalizedIndex];
      const source = String(baseTrack?.server || baseTrack?.source || "netease").toLowerCase();
      if (!baseTrack?.id || !GD_SOURCES.has(source)) return originalSelectIndex(index, autoplay, restorePosition);

      this.currentIndex = normalizedIndex;
      this.currentTrack = baseTrack;
      this.restorePositionPending = restorePosition;
      this.updateCurrentUi();

      const resolved = await resolveTrack(baseTrack);
      if (token !== selectToken || this.destroyed) return;
      if (!resolved.url) {
        this.showToast("GD-Studio 没有返回可播放音源");
        return;
      }

      Object.assign(this.queue[normalizedIndex], resolved);
      this.currentTrack = this.queue[normalizedIndex];
      this.updateCurrentUi();
      // Lyrics are fetched after audio starts; do not block or parse stale lyrics.
      this.audioCandidates = resolved.__audioCandidates?.length ? resolved.__audioCandidates.slice() : [resolved.url];
      this.playbackRequested = Boolean(autoplay);
      this.audioCandidateIndex = 0;
      this.audio.src = this.audioCandidates[0];
      this.audio.load();
      if (autoplay) this.audio.play().catch(() => this.showToast("当前 GD-Studio 音源播放失败，正在尝试备用线路"));
      this.saveState(true);
      hydratePlayingMetadata(this, resolved);
    };

    const chipText = app.dom?.sourceChip?.querySelector("span:last-child");
    if (chipText) chipText.textContent = "QQ 音乐搜索 · Supabase";
    app.root?.setAttribute("data-music-provider", "gdstudio-direct");
    return true;
  };

  const tryPatch = () => patch(window.SmallJiaMusic);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => setTimeout(tryPatch, 0), { once: true });
  else setTimeout(tryPatch, 0);
  document.addEventListener("pjax:complete", () => setTimeout(tryPatch, 0));
  let attempts = 0;
  const timer = setInterval(() => { attempts += 1; if (tryPatch() || attempts > 80) clearInterval(timer); }, 100);
})();