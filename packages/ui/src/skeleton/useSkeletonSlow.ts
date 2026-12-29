import { useEffect, useState } from "react";
import { mediaQueries } from "../tokens/layout.ts";
import { motion } from "../tokens/motion.ts";
import { useMediaQuery } from "../useMediaQuery.ts";

/**
 * CMP-22@PoC «Повільне завантаження»: true once the skeleton has been up long enough for «Ще завантажується…»:
 * 10 s, or 3 s when the system asks for reduced motion, where the shapes stand still and look stuck sooner.
 */
export function useSkeletonSlow(): boolean {
  const still = useMediaQuery(mediaQueries.reducedMotion);
  const ms = motion[still ? "duration-skeleton-slow-still" : "duration-skeleton-slow"];
  const [late, setLate] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(id);
  }, [ms]);
  return late;
}
