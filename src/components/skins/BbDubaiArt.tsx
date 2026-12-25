import { useEffect, useRef, useState } from 'react';
import { useAppStore } from '@/stores/appStore';
import bbDubaiPortrait from '@/assets/skins/bb-dubai-portrait.webp';
import bbDubaiTrialPortrait from '@/assets/skins/bb-dubai-trial-portrait.webp';
import bbDubaiIdleClip from '@/assets/skins/bb-dubai-idle.webm';
import { useSkinMotion } from './useSkinMotion';

type Playback = 'loading' | 'playing' | 'failed';

/**
 * BB 立绘：蓝金款是静态立绘，紫金款在允许动效时循环播放无声 webm。
 *
 * 动态与静态是二选一：视频真正开始播放后才隐藏静态立绘，播放失败或不允许
 * 动效时只显示静态立绘，避免出现两层人物叠在一起。
 */
export function BbDubaiArt({ animated, className }: { animated: boolean; className?: string }) {
  const skinId = useAppStore((state) => state.skinId);
  const motionPreferred = useAppStore(
    (state) => state.skinBbDubaiAnimated && !state.skinReducedMotion,
  );
  const { systemReduced, pageVisible } = useSkinMotion();
  const purple = skinId === 'bb-dubai-purple';
  const motion = animated && purple && motionPreferred && !systemReduced && pageVisible;
  const poster = purple ? bbDubaiTrialPortrait : bbDubaiPortrait;
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playback, setPlayback] = useState<Playback>('loading');

  useEffect(() => {
    if (!motion) {
      setPlayback('loading');
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    let active = true;
    video.muted = true;
    void video.play().catch(() => {
      if (active) setPlayback('failed');
    });
    return () => {
      active = false;
      video.pause();
    };
  }, [motion]);

  const showVideo = motion && playback !== 'failed';
  const showPoster = !(showVideo && playback === 'playing');

  return (
    <span className={className ? `bb-dubai-art ${className}` : 'bb-dubai-art'}>
      {showPoster && <img src={poster} alt="" draggable={false} />}
      {showVideo && (
        <video
          ref={videoRef}
          src={bbDubaiIdleClip}
          poster={poster}
          data-playing={playback === 'playing'}
          muted
          loop
          autoPlay
          playsInline
          preload="auto"
          onPlaying={() => setPlayback('playing')}
          onError={() => setPlayback('failed')}
          aria-hidden="true"
        />
      )}
    </span>
  );
}
