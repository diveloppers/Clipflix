'use client';

import { useRootBackGuard } from '../../lib/back';

export default function HistoryGuard() {
  useRootBackGuard();
  return null;
}
