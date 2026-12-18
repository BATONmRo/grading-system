import { platform } from './service.js';

export const {
  getSession, signIn, signOut, loadJournal, saveStages, loadProgress,
} = platform;
