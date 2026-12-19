import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import {
  MaximizeIcon,
  MinimizeIcon,
  PauseIcon,
  PlayIcon,
  Volume2Icon,
  VolumeXIcon,
} from "lucide-react";

import { formatClock } from "@/features/player/playback-meta";
import { currentFullscreenElement } from "@/features/player/fullscreen";
import { isFireTvDisplay } from "@/lib/fire-tv";
import {
  locateTrickplayThumbnail,
  trickplayTileUrl,
  type TrickplayMetadata,
} from "@/features/player/trickplay";

const HIDE_CONTROLS_DELAY_MS = 3_000;
const SEEK_STEP_SECONDS = 5;
const SEEK_PAGE_SECONDS = 30;

const CONTROL_BUTTON_CLASS =
  "inline-flex size-8 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white fire:size-11";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isKeyboardFocusInside(
  target: EventTarget | null,
  container: HTMLElement | null,
): boolean {
  return (
    container !== null &&
    target instanceof HTMLElement &&
    container.contains(target) &&
    target.matches(":focus-visible")
  );
}

export function PlayerControls({
  videoRef,
  frameRef,
  itemId,
  mediaSourceId,
  trickplay,
  onTogglePlay,
  onToggleMute,
  onSeek,
  onToggleFullscreen,
}: {
  videoRef: RefObject<HTMLVideoElement | null>;
  frameRef: RefObject<HTMLDivElement | null>;
  itemId: string;
  mediaSourceId?: string;
  trickplay?: TrickplayMetadata;
  onTogglePlay: () => void;
  onToggleMute: () => void;
  onSeek: (seconds: number) => void;
  onToggleFullscreen: () => void;
}) {
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);
  const hidingRef = useRef(false);

  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [paused, setPaused] = useState(true);
  const [ended, setEnded] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [pointerOffset, setPointerOffset] = useState(0);
  const [timelineWidth, setTimelineWidth] = useState(0);
  const [popoverWidth, setPopoverWidth] = useState(0);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [visible, setVisible] = useState(true);
  const [focusInside, setFocusInside] = useState(false);

  const syncVideo = useCallback(() => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    setDuration(Number.isFinite(video.duration) ? video.duration : 0);
    setCurrentTime(Number.isFinite(video.currentTime) ? video.currentTime : 0);
    setPaused(video.paused);
    setEnded(video.ended);
    setMuted(video.muted);
    setVolume(video.volume);
  }, [videoRef]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    const events = [
      "play",
      "pause",
      "ended",
      "timeupdate",
      "durationchange",
      "loadedmetadata",
      "seeked",
      "volumechange",
      "emptied",
    ] as const;
    const clearScrub = () => {
      if (!draggingRef.current) {
        setScrubTime(null);
      }
    };
    for (const event of events) {
      video.addEventListener(event, syncVideo);
    }
    video.addEventListener("timeupdate", clearScrub);
    video.addEventListener("seeked", clearScrub);
    syncVideo();
    return () => {
      for (const event of events) {
        video.removeEventListener(event, syncVideo);
      }
      video.removeEventListener("timeupdate", clearScrub);
      video.removeEventListener("seeked", clearScrub);
    };
  }, [itemId, syncVideo, videoRef]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) {
      return;
    }
    frame.classList.toggle("cursor-none", !visible);
    return () => frame.classList.remove("cursor-none");
  }, [frameRef, visible]);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    clearHideTimer();
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      const video = videoRef.current;
      const controls = controlsRef.current;
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (
        video &&
        !video.paused &&
        !video.ended &&
        controls &&
        !controls.hasAttribute("inert") &&
        (isFireTvDisplay() || !isKeyboardFocusInside(active, controls))
      ) {
        if (isFireTvDisplay() && active && controls.contains(active)) {
          hidingRef.current = true;
          active.blur();
          hidingRef.current = false;
        }
        setVisible(false);
      }
    }, HIDE_CONTROLS_DELAY_MS);
  }, [clearHideTimer, videoRef]);

  const revealControls = useCallback(() => {
    setVisible(true);
    scheduleHide();
  }, [scheduleHide]);

  useEffect(() => {
    const update = () => {
      setFullscreen(currentFullscreenElement() === frameRef.current);
      // Fullscreen can move or clear DOM focus without a matching blur event.
      // Re-sync and restart the hide timer so the bar does not stay stuck open.
      setFocusInside(isKeyboardFocusInside(document.activeElement, controlsRef.current));
      revealControls();
    };
    update();
    document.addEventListener("fullscreenchange", update);
    document.addEventListener("webkitfullscreenchange", update);
    return () => {
      document.removeEventListener("fullscreenchange", update);
      document.removeEventListener("webkitfullscreenchange", update);
    };
  }, [revealControls]);

  useEffect(() => {
    if (paused || ended || (focusInside && !isFireTvDisplay())) {
      setVisible(true);
      clearHideTimer();
      return;
    }
    scheduleHide();
  }, [clearHideTimer, ended, focusInside, paused, scheduleHide]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) {
      return;
    }
    const handlePointer = () => revealControls();
    frame.addEventListener("pointermove", handlePointer);
    frame.addEventListener("pointerdown", handlePointer);
    window.addEventListener("keydown", handlePointer);
    return () => {
      frame.removeEventListener("pointermove", handlePointer);
      frame.removeEventListener("pointerdown", handlePointer);
      window.removeEventListener("keydown", handlePointer);
      clearHideTimer();
    };
  }, [clearHideTimer, frameRef, revealControls]);

  const seekable = duration > 0;
  const rawDisplayTime = scrubTime ?? currentTime;
  const displayTime = seekable
    ? clamp(rawDisplayTime, 0, duration)
    : Math.max(0, rawDisplayTime);
  const progressPercent = seekable ? clamp((displayTime / duration) * 100, 0, 100) : 0;

  const showPreview = seekable && (hoverTime !== null || dragging);
  const previewTime = clamp(scrubTime ?? hoverTime ?? 0, 0, duration);
  const thumbnail =
    showPreview && trickplay
      ? locateTrickplayThumbnail(trickplay, previewTime)
      : undefined;
  const tileUrl =
    thumbnail && trickplay
      ? trickplayTileUrl(itemId, mediaSourceId, trickplay.width, thumbnail.tileIndex)
      : undefined;
  const previewWidth = trickplay
    ? Math.min(160, (120 * trickplay.width) / trickplay.height)
    : 0;
  const previewHeight = trickplay
    ? (previewWidth * trickplay.height) / trickplay.width
    : 0;
  const activeTileIndex = thumbnail?.tileIndex;
  const totalTiles = trickplay
    ? Math.ceil(trickplay.thumbnailCount / (trickplay.tileWidth * trickplay.tileHeight))
    : 0;

  useEffect(() => {
    if (!trickplay || activeTileIndex === undefined) {
      return;
    }
    for (const index of [activeTileIndex - 1, activeTileIndex + 1]) {
      if (index < 0 || index >= totalTiles) {
        continue;
      }
      const image = new Image();
      image.src = trickplayTileUrl(itemId, mediaSourceId, trickplay.width, index);
    }
  }, [activeTileIndex, itemId, mediaSourceId, totalTiles, trickplay]);

  useLayoutEffect(() => {
    if (!showPreview) {
      return;
    }
    const width = popoverRef.current?.getBoundingClientRect().width ?? 0;
    setPopoverWidth((previous) => (previous === width ? previous : width));
  }, [failedUrl, previewTime, showPreview, trickplay]);

  const popoverLeft = (() => {
    if (timelineWidth <= 0) {
      return 0;
    }
    if (timelineWidth <= popoverWidth) {
      return timelineWidth / 2;
    }
    const half = popoverWidth / 2;
    return clamp(pointerOffset, half, timelineWidth - half);
  })();

  function updatePointerPosition(offset: number, width: number) {
    setPointerOffset(offset);
    setTimelineWidth(width);
  }

  function timelinePoint(clientX: number): { seconds: number; offset: number; width: number } | null {
    const timeline = timelineRef.current;
    if (!timeline) {
      return null;
    }
    const rect = timeline.getBoundingClientRect();
    if (!(rect.width > 0)) {
      return null;
    }
    const offset = clientX - rect.left;
    return {
      seconds: clamp(offset / rect.width, 0, 1) * duration,
      offset,
      width: rect.width,
    };
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!seekable || draggingRef.current) {
      return;
    }
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    const point = timelinePoint(event.clientX);
    if (!point) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    draggingRef.current = true;
    setDragging(true);
    setScrubTime(point.seconds);
    updatePointerPosition(point.offset, point.width);
    onSeek(point.seconds);
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!seekable) {
      return;
    }
    const point = timelinePoint(event.clientX);
    if (!point) {
      return;
    }
    updatePointerPosition(point.offset, point.width);
    if (draggingRef.current) {
      setScrubTime(point.seconds);
      onSeek(point.seconds);
    } else {
      setScrubTime(null);
      setHoverTime(point.seconds);
    }
  }

  function handlePointerEnd(event: PointerEvent<HTMLDivElement>) {
    if (!draggingRef.current) {
      return;
    }
    const point = timelinePoint(event.clientX);
    const finalSeconds = point?.seconds ?? scrubTime;
    draggingRef.current = false;
    setDragging(false);
    if (point) {
      updatePointerPosition(point.offset, point.width);
    }
    if (finalSeconds !== null) {
      onSeek(finalSeconds);
    }

    const timeline = timelineRef.current;
    const rect = timeline?.getBoundingClientRect();
    const overTimeline =
      rect !== undefined &&
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom;
    if (event.pointerType !== "mouse" || !overTimeline || finalSeconds === null) {
      setHoverTime(null);
    } else {
      setHoverTime(finalSeconds);
    }
  }

  function handlePointerLeave() {
    if (!draggingRef.current) {
      setHoverTime(null);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!seekable) {
      return;
    }
    let target: number;
    switch (event.key) {
      case "ArrowLeft":
        target = displayTime - SEEK_STEP_SECONDS;
        break;
      case "ArrowRight":
        target = displayTime + SEEK_STEP_SECONDS;
        break;
      case "PageDown":
        target = displayTime - SEEK_PAGE_SECONDS;
        break;
      case "PageUp":
        target = displayTime + SEEK_PAGE_SECONDS;
        break;
      case "Home":
        target = 0;
        break;
      case "End":
        target = duration;
        break;
      default:
        return;
    }
    event.preventDefault();
    onSeek(clamp(target, 0, duration));
  }

  function handleVolumeChange(event: ChangeEvent<HTMLInputElement>) {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    const value = Number(event.currentTarget.value);
    video.volume = value;
    video.muted = value === 0;
  }

  function handleFocus(event: FocusEvent<HTMLDivElement>) {
    setFocusInside(isKeyboardFocusInside(event.target, event.currentTarget));
    revealControls();
  }

  function handleBlur(event: FocusEvent<HTMLDivElement>) {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) {
      revealControls();
      return;
    }
    setFocusInside(false);
    if (hidingRef.current) return;
    revealControls();
  }

  const playing = !paused && !ended;

  return (
    <div
      ref={controlsRef}
      data-player-controls=""
      className={`absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/80 via-black/40 to-transparent px-3 pb-2 pt-3 text-white transition-opacity duration-300${
        visible ? "" : " pointer-events-none opacity-0"
      }`}
      inert={!visible}
      aria-hidden={visible ? undefined : "true"}
      onFocus={handleFocus}
      onBlur={handleBlur}
    >
      <div className="relative">
        <div
          ref={timelineRef}
          role="slider"
          data-dpad-player-timeline=""
          tabIndex={seekable ? 0 : -1}
          aria-label="Seek"
          aria-valuemin={0}
          aria-valuemax={Math.floor(duration)}
          aria-valuenow={Math.floor(displayTime)}
          aria-valuetext={`${formatClock(displayTime)} of ${formatClock(duration)}`}
          aria-disabled={seekable ? undefined : "true"}
          className="flex h-5 cursor-pointer touch-none select-none items-center rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white fire:h-11"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          onPointerEnter={handlePointerMove}
          onPointerLeave={handlePointerLeave}
          onKeyDown={handleKeyDown}
        >
          <div className="relative h-1 w-full rounded-full bg-white/30 fire:h-1.5">
            <div
              className="h-full rounded-full bg-white"
              style={{ width: `${progressPercent}%` }}
            />
            <span
              className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow fire:size-4"
              style={{ left: `${progressPercent}%` }}
            />
          </div>
        </div>
        {showPreview ? (
          <div
            ref={popoverRef}
            className="pointer-events-none absolute bottom-full z-20 mb-2 whitespace-nowrap"
            style={{ left: popoverLeft, transform: "translateX(-50%)" }}
          >
            <div className="overflow-hidden rounded-lg border border-white/15 bg-black/90 shadow-lg">
              {trickplay && thumbnail && tileUrl && failedUrl !== tileUrl ? (
                <div
                  className="relative overflow-hidden"
                  style={{ width: previewWidth, height: previewHeight }}
                >
                  <img
                    src={tileUrl}
                    alt=""
                    draggable={false}
                    className="block max-w-none select-none"
                    style={{
                      width: previewWidth * trickplay.tileWidth,
                      height: previewHeight * trickplay.tileHeight,
                      transform: `translate(-${thumbnail.column * previewWidth}px, -${
                        thumbnail.row * previewHeight
                      }px)`,
                    }}
                    onError={() => setFailedUrl(tileUrl)}
                  />
                </div>
              ) : null}
              <div className="px-2 py-1 text-center text-xs tabular-nums">
                {formatClock(previewTime)}
              </div>
            </div>
          </div>
        ) : null}
      </div>
      <div className="flex h-8 items-center gap-1 fire:h-11">
        <button
          type="button"
          className={CONTROL_BUTTON_CLASS}
          data-dpad-autofocus=""
          onClick={onTogglePlay}
          aria-label={playing ? "Pause" : "Play"}
        >
          {playing ? (
            <PauseIcon className="size-5" aria-hidden="true" />
          ) : (
            <PlayIcon className="size-5" aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          className={CONTROL_BUTTON_CLASS}
          onClick={onToggleMute}
          aria-label={muted ? "Unmute" : "Mute"}
        >
          {muted ? (
            <VolumeXIcon className="size-5" aria-hidden="true" />
          ) : (
            <Volume2Icon className="size-5" aria-hidden="true" />
          )}
        </button>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={muted ? 0 : volume}
          onChange={handleVolumeChange}
          aria-label="Volume"
          className="ml-1 hidden h-1 w-20 accent-white sm:block fire:hidden"
        />
        <span className="ml-auto shrink-0 text-xs tabular-nums fire:text-sm">
          {formatClock(displayTime)} / {formatClock(duration)}
        </span>
        <button
          type="button"
          className={CONTROL_BUTTON_CLASS}
          onClick={onToggleFullscreen}
          aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
        >
          {fullscreen ? (
            <MinimizeIcon className="size-5" aria-hidden="true" />
          ) : (
            <MaximizeIcon className="size-5" aria-hidden="true" />
          )}
        </button>
      </div>
    </div>
  );
}
