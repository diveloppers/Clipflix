import React, {useEffect, useState} from 'react';
import {useDelayRender} from 'remotion';
import {loadFont as loadAnton, fontFamily as antonFamily} from '@remotion/google-fonts/Anton';
import {loadFont as loadBebas, fontFamily as bebasFamily} from '@remotion/google-fonts/BebasNeue';
import {loadFont as loadBangers, fontFamily as bangersFamily} from '@remotion/google-fonts/Bangers';
import {loadFont as loadMontserrat, fontFamily as montserratFamily} from '@remotion/google-fonts/Montserrat';
import {loadFont as loadPoppins, fontFamily as poppinsFamily} from '@remotion/google-fonts/Poppins';
import {loadFont as loadNoto, fontFamily as notoFamily} from '@remotion/google-fonts/NotoSans';
import {loadFont as loadArabic, fontFamily as arabicFamily} from '@remotion/google-fonts/NotoSansArabic';
import type {FontId} from './props';

type Waitable = {waitUntilDone: () => Promise<unknown>};

const displayLoaders: Record<FontId, () => Waitable> = {
  anton: () => loadAnton('normal', {weights: ['400'], subsets: ['latin']}),
  bebas_neue: () => loadBebas('normal', {weights: ['400'], subsets: ['latin']}),
  bangers: () => loadBangers('normal', {weights: ['400'], subsets: ['latin']}),
  montserrat: () => loadMontserrat('normal', {weights: ['700'], subsets: ['latin']}),
  poppins: () => loadPoppins('normal', {weights: ['700'], subsets: ['latin']}),
  noto_sans: () => loadNoto('normal', {weights: ['700'], subsets: ['latin', 'latin-ext']}),
};

export const DISPLAY_FAMILIES: Record<FontId, string> = {
  anton: antonFamily,
  bebas_neue: bebasFamily,
  bangers: bangersFamily,
  montserrat: montserratFamily,
  poppins: poppinsFamily,
  noto_sans: notoFamily,
};

export function captionFontFamily(font: FontId, rtl: boolean): string {
  if (rtl) return `'${arabicFamily}', '${notoFamily}', sans-serif`;
  return `'${DISPLAY_FAMILIES[font] || antonFamily}', '${notoFamily}', sans-serif`;
}

// Loads only the fonts this render needs and blocks rendering until the browser
// has them. In the Player preview delayRender() is a no-op, so playback is not
// blocked there.
export const FontLoader: React.FC<{
  font: FontId;
  rtl: boolean;
  children: React.ReactNode;
}> = ({font, rtl, children}) => {
  const {delayRender, continueRender, cancelRender} = useDelayRender();
  const [handle] = useState(() => delayRender('ClipFlix fonts'));

  useEffect(() => {
    let cancelled = false;
    const tasks: Promise<unknown>[] = [
      (displayLoaders[font] || displayLoaders.anton)().waitUntilDone(),
      rtl
        ? loadArabic('normal', {weights: ['700'], subsets: ['arabic', 'latin']}).waitUntilDone()
        : loadNoto('normal', {weights: ['700'], subsets: ['latin', 'latin-ext']}).waitUntilDone(),
    ];
    Promise.all(tasks)
      .then(() => {
        if (!cancelled) continueRender(handle);
      })
      .catch((err: unknown) => {
        if (!cancelled) cancelRender(err instanceof Error ? err : new Error(String(err)));
      });
    return () => {
      cancelled = true;
    };
  }, [font, rtl, handle, continueRender, cancelRender]);

  return <>{children}</>;
};
