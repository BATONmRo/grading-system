import * as platform from '../platform/index.js';
import { mountRoster } from '../roster/index.js';
import { mountTeacher } from './teacher.js';

mountTeacher(document.getElementById('app'), { ...platform, mountRoster });
