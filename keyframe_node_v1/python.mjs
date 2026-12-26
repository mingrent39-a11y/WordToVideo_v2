import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

// A project virtualenv keeps the two OpenCV tools on the same interpreter,
// also when the workbench is started outside an activated shell.
const windows=process.platform==='win32';
const local=fileURLToPath(new URL('../tools/keyframe-python/'+(windows?'Scripts/python.exe':'bin/python'),import.meta.url));
export const python=existsSync(local)?local:(windows?'python':'python3');
