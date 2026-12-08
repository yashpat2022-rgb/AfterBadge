import { useEffect, useId, useRef, useState } from "react";

const MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const DURATION = 1280;

function ease(progress: number) {
  const t = Math.min(1, Math.max(0, progress));
  return t * t * (3 - 2 * t);
}

export default function GarageStartup() {
  const [show, setShow] = useState(() =>
    typeof window !== "undefined" && !window.matchMedia(MOTION_QUERY).matches,
  );
  const apertureId = "garage-aperture-" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const maskId = "garage-mask-" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const overlayRef = useRef<HTMLDivElement>(null);
  const maskCamera = useRef<SVGGElement>(null);
  const camera = useRef<SVGGElement>(null);
  const door = useRef<SVGGElement>(null);
  const openingShade = useRef<SVGRectElement>(null);

  function skip() {
    setShow(false);
    document.getElementById("main")?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!show) return;
    const motion = window.matchMedia(MOTION_QUERY);
    if (motion.matches) {
      setShow(false);
      return;
    }

    const start = performance.now();
    let frame = 0;
    function animate(now: number) {
      const ms = now - start;
      if (ms >= DURATION) {
        setShow(false);
        return;
      }

      // First lift the door, then move the camera through the same opening.
      const lift = ease((ms - 115) / 550);
      const push = ease((ms - 530) / 750);
      const zoom = Math.pow(13, push);
      const transform = "scale(" + zoom + ")";
      maskCamera.current?.setAttribute("transform", transform);
      camera.current?.setAttribute("transform", transform);
      door.current?.setAttribute("transform", "translate(0 " + (-122 * lift) + ")");
      openingShade.current?.setAttribute("opacity", String(1 - ease((ms - 480) / 400)));
      frame = requestAnimationFrame(animate);
    }

    const onMotionChange = () => {
      if (motion.matches) setShow(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && overlayRef.current?.contains(document.activeElement)) skip();
      else if (event.key === "Escape") setShow(false);
    };
    const onFocus = (event: FocusEvent) => {
      // Keyboard navigation into the app never has to wait for the animation.
      if (event.target instanceof Node && !overlayRef.current?.contains(event.target)) setShow(false);
    };

    motion.addEventListener("change", onMotionChange);
    window.addEventListener("keydown", onKey);
    window.addEventListener("focusin", onFocus);
    frame = requestAnimationFrame(animate);
    return () => {
      cancelAnimationFrame(frame);
      motion.removeEventListener("change", onMotionChange);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("focusin", onFocus);
    };
  }, [show]);

  if (!show) return null;

  return (
    <div className="garage-startup" ref={overlayRef}>
      <svg viewBox="0 0 1020 624" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
        <defs>
          <clipPath id={apertureId}>
            <rect x="-82" y="-61" width="164" height="122" />
          </clipPath>
          <mask id={maskId} x="0" y="0" width="1020" height="624" maskUnits="userSpaceOnUse">
            <rect width="1020" height="624" fill="white" />
            <g transform="translate(510 312)">
              <g ref={maskCamera}>
                <rect x="-82" y="-61" width="164" height="122" fill="black" />
              </g>
            </g>
          </mask>
        </defs>

        <rect width="1020" height="624" fill="#17191C" mask={"url(#" + maskId + ")"} />
        <g transform="translate(510 312)">
          <g ref={camera} strokeLinecap="round" strokeLinejoin="round">
            <path d="M-106 66V-81L0-135 106-81V66H82V-61H-82V66Z" fill="#202123" />
            <rect ref={openingShade} x="-82" y="-61" width="164" height="122" fill="#101113" />
            <g clipPath={"url(#" + apertureId + ")"}>
              <g ref={door}>
                <rect x="-81" y="-61" width="162" height="122" fill="#302722" />
                <path d="M-80-36H80M-80-13H80M-80 10H80M-80 33H80" stroke="#A66E53" strokeWidth="1.25" />
                <path d="M-80 60H80M-12 49H12" stroke="#CB8A65" strokeWidth="2.1" />
              </g>
            </g>
            <path d="M-110-79L0-135 110-79M-103-75V65H-82V-61H82V65H103V-75M-9-86H9"
              fill="none" stroke="#CB8A65" strokeWidth="2.5" />
          </g>
        </g>
      </svg>
      <button type="button" className="garage-startup-skip" onClick={skip}>Skip intro</button>
    </div>
  );
}
