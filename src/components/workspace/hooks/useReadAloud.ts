import { useSyncExternalStore } from "react";
import { getReadAloudPrefs, getReadingId, getVoices, subscribeReadAloud } from "@/lib/ui/read-aloud";

const NO_VOICES: readonly SpeechSynthesisVoice[] = [];
const noPrefs = { allowOnline: false, personas: {} };

/** 正在读的那条消息；没在读就是 null */
export const useReadingId = () => useSyncExternalStore(subscribeReadAloud, getReadingId, () => null);

export const useReadAloudPrefs = () => useSyncExternalStore(subscribeReadAloud, getReadAloudPrefs, () => noPrefs);

export const useVoices = () => useSyncExternalStore(subscribeReadAloud, getVoices, () => NO_VOICES);
