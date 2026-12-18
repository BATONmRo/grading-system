import { loadProgress } from '../platform/index.js';
import { mountStudent } from './student.js';

mountStudent(document.getElementById('app'), { loadProgress });
