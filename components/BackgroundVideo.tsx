'use client';

import { useEffect, useRef } from 'react';

const INTERACTION_EVENTS = ['pointerdown', 'touchstart', 'keydown'] as const;

/**
 * Full-bleed background video that loops forever.
 *
 * The clip is cut as a seamless loop (its last 2 s crossfade into its
 * opening), so the native `loop` restart is invisible. This component only
 * keeps playback alive where browsers would otherwise leave it paused:
 * returning to the tab/app (iOS pauses inline video when switching apps),
 * back/forward-cache restores, and devices that block autoplay until the
 * first interaction (e.g. iPhone Low Power Mode).
 */
export default function BackgroundVideo() {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;

    const play = () => {
      if (video.paused) video.play().catch(() => {});
    };

    const onVisible = () => {
      if (document.visibilityState === 'visible') play();
    };

    // Safety net for engines that ever skip `loop`.
    const onEnded = () => {
      video.currentTime = 0;
      play();
    };

    const removeInteraction = () => {
      INTERACTION_EVENTS.forEach((e) => document.removeEventListener(e, onInteraction));
    };
    function onInteraction() {
      play();
      removeInteraction();
    }

    play();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', play);
    video.addEventListener('ended', onEnded);
    INTERACTION_EVENTS.forEach((e) =>
      document.addEventListener(e, onInteraction, { passive: true }),
    );

    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', play);
      video.removeEventListener('ended', onEnded);
      removeInteraction();
    };
  }, []);

  return (
    // eslint-disable-next-line jsx-a11y/media-has-caption
    <video
      ref={ref}
      className="absolute inset-0 w-full h-full object-cover"
      autoPlay
      muted
      loop
      playsInline
      preload="none"
      poster="/bg-video-loop-poster.jpg"
      aria-hidden="true"
    >
      <source src="/bg-video-loop.mp4" type="video/mp4" />
      <source src="/bg-video-loop.webm" type="video/webm" />
    </video>
  );
}
