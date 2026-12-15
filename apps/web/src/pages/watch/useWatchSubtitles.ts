import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type MutableRefObject } from 'react';
import { api } from '../../lib/api';
import type { MediaStreamAttachment } from '../../lib/playbackEngine';
import { savePlayerPrefs, shouldAutoEnableSubtitle, type PlayerPrefs } from '../../lib/playerPrefs';
import { findActiveSubtitleTexts, parseSubtitleText, readLocalSubtitleFile, type SubtitleCue } from '../../lib/subtitles';
import type { SubtitleTrack } from '../../types/api';
import type { AspectMode, HlsTrackOption, ManagedSubtitleTrack, SubBg, SubColor, SubFontSize, SubPos } from './types';

interface UseWatchSubtitlesOptions {
  itemId?: string;
  planSubtitles?: SubtitleTrack[];
  hlsSubTracks: HlsTrackOption[];
  attachmentRef: MutableRefObject<MediaStreamAttachment | null>;
  currentTimeSec: number;
  initialPrefs: PlayerPrefs;
  aspectMode: AspectMode;
  showToast: (msg: string) => void;
}

export function useWatchSubtitles({
  itemId,
  planSubtitles,
  hlsSubTracks,
  attachmentRef,
  currentTimeSec,
  initialPrefs,
  aspectMode,
  showToast,
}: UseWatchSubtitlesOptions) {
  const subFileInputRef = useRef<HTMLInputElement>(null);
  const subCueCacheRef = useRef<Map<string, SubtitleCue[]>>(new Map());
  const subtitleUserDisabledRef = useRef(true);
  const activeSubIdRef = useRef<string | null>(null);

  const [onlineSubs, setOnlineSubs] = useState<SubtitleTrack[]>([]);
  const [onlineSubsLoading, setOnlineSubsLoading] = useState(false);
  const [localSubs, setLocalSubs] = useState<ManagedSubtitleTrack[]>([]);
  const [activeSubId, setActiveSubId] = useState<string | null>(null);
  const [activeCues, setActiveCues] = useState<SubtitleCue[]>([]);
  const [subLoading, setSubLoading] = useState(false);
  const [subOffsetSec, setSubOffsetSec] = useState<number>(initialPrefs.subOffsetSec);
  const [subFontSize, setSubFontSize] = useState<SubFontSize>(initialPrefs.subFontSize);
  const [subColor, setSubColor] = useState<SubColor>(initialPrefs.subColor);
  const [subBg, setSubBg] = useState<SubBg>(initialPrefs.subBg);
  const [subPos, setSubPos] = useState<SubPos>(initialPrefs.subPos);

  useEffect(() => { activeSubIdRef.current = activeSubId; }, [activeSubId]);

  useEffect(() => {
    savePlayerPrefs({ aspectMode, subFontSize, subColor, subBg, subPos, subOffsetSec });
  }, [aspectMode, subFontSize, subColor, subBg, subPos, subOffsetSec]);

  useEffect(() => {
    if (!itemId) return;
    let cancelled = false;
    subtitleUserDisabledRef.current = true;
    setActiveSubId(null);
    setActiveCues([]);
    setOnlineSubsLoading(true);
    api.getItemSubtitles(itemId)
      .then((res) => { if (!cancelled) setOnlineSubs(res.subtitles ?? []); })
      .catch(() => { if (!cancelled) setOnlineSubs([]); })
      .finally(() => { if (!cancelled) setOnlineSubsLoading(false); });
    return () => { cancelled = true; };
  }, [itemId]);

  const managedSubtitles: ManagedSubtitleTrack[] = useMemo(() => [
    ...localSubs,
    ...(planSubtitles ?? []).map((s, i) => ({
      id: `quark-${i}-${s.url}`,
      label: s.label,
      language: s.language,
      origin: 'quark' as const,
      url: s.url,
    })),
    ...hlsSubTracks.map((h) => ({
      id: `hls-${h.index}`,
      label: `内封 · ${h.name}`,
      language: h.lang || 'und',
      origin: 'hls' as const,
      hlsTrackIndex: h.index,
    })),
    ...onlineSubs.map((s, i) => ({
      id: `online-${i}-${s.url}`,
      label: s.label,
      language: s.language,
      origin: 'online' as const,
      url: s.url,
    })),
  ], [localSubs, planSubtitles, hlsSubTracks, onlineSubs]);

  const selectSubtitleTrack = useCallback(async (trackId: string | null) => {
    setActiveSubId(trackId);
    const hls = attachmentRef.current?.hls ?? null;
    if (!trackId) {
      subtitleUserDisabledRef.current = true;
      setActiveCues([]);
      if (hls) hls.subtitleTrack = -1;
      showToast('字幕已关闭');
      return;
    }
    subtitleUserDisabledRef.current = false;
    const track = managedSubtitles.find((t) => t.id === trackId);
    if (!track) return;
    if (track.origin === 'hls' && track.hlsTrackIndex !== undefined) {
      setActiveCues([]);
      if (hls) { hls.subtitleDisplay = true; hls.subtitleTrack = track.hlsTrackIndex; }
      showToast(`字幕：${track.label}`);
      return;
    }
    if (hls) hls.subtitleTrack = -1;
    if (track.cues) { setActiveCues(track.cues); showToast(`字幕：${track.label}`); return; }
    if (!track.url) return;
    const cached = subCueCacheRef.current.get(track.url);
    if (cached) { setActiveCues(cached); showToast(`字幕：${track.label}`); return; }
    setSubLoading(true);
    try {
      const resp = await fetch(track.url, { credentials: 'include' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const cues = parseSubtitleText(await resp.text());
      subCueCacheRef.current.set(track.url, cues);
      setActiveCues(cues);
      showToast(`已加载字幕（${cues.length} 条）`);
    } catch {
      setActiveCues([]);
      showToast('字幕加载失败，请尝试其他字幕轨或上传本地字幕');
    } finally {
      setSubLoading(false);
    }
  }, [attachmentRef, managedSubtitles, showToast]);

  useEffect(() => {
    const quarkSub = managedSubtitles.find((t) => t.origin === 'quark');
    if (
      shouldAutoEnableSubtitle({
        userDisabled: subtitleUserDisabledRef.current,
        activeSubId,
        hasQuarkSub: Boolean(quarkSub),
      }) &&
      quarkSub
    ) {
      void selectSubtitleTrack(quarkSub.id);
    }
  }, [managedSubtitles, activeSubId, selectSubtitleTrack]);

  const handleLocalSubtitleUpload = useCallback(async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const cues = parseSubtitleText(await readLocalSubtitleFile(file));
      if (cues.length === 0) { showToast('未能解析出有效字幕条目，请确认文件为 SRT / VTT / ASS 格式'); return; }
      const id = `local-${Date.now()}-${file.name}`;
      setLocalSubs((prev) => [{ id, label: `本地 · ${file.name}`, language: 'zh', origin: 'local', cues }, ...prev]);
      setActiveSubId(id);
      setActiveCues(cues);
      if (attachmentRef.current?.hls) attachmentRef.current.hls.subtitleTrack = -1;
      showToast(`已加载本地字幕：${file.name}（${cues.length} 条）`);
    } catch { showToast('读取本地字幕文件失败'); }
  }, [attachmentRef, showToast]);

  const activeSubtitleLines = useMemo(
    () => findActiveSubtitleTexts(activeCues, currentTimeSec, subOffsetSec),
    [activeCues, currentTimeSec, subOffsetSec],
  );

  const adjustSubOffset = useCallback((step: number) => {
    setSubOffsetSec((cur) => {
      const next = step === 0 ? 0 : Math.round(Math.max(-30, Math.min(30, cur + step)) * 10) / 10;
      showToast(`字幕同步：${next > 0 ? `+${next}` : next}s`);
      return next;
    });
  }, [showToast]);

  return {
    subFileInputRef,
    activeSubIdRef,
    managedSubtitles,
    activeSubId,
    activeCues,
    activeSubtitleLines,
    onlineSubsLoading,
    subLoading,
    subOffsetSec,
    subFontSize,
    subColor,
    subBg,
    subPos,
    setSubFontSize,
    setSubColor,
    setSubBg,
    setSubPos,
    adjustSubOffset,
    selectSubtitleTrack,
    handleLocalSubtitleUpload,
  };
}
