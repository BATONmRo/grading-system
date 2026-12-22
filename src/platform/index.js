import { platform } from './service.js';

export const {
  getSession, signIn, signOut, loadJournal, loadAttendance, saveStages, loadProgress,
} = platform;
