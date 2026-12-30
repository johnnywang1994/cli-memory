import { closeSync, constants, openSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const IS_DARWIN = process.platform === 'darwin';
const CLOSE_ON_EXEC = IS_DARWIN ? 0x1000000 : 0x80000;
const BASE_FLAGS = constants.O_RDONLY | constants.O_NONBLOCK | CLOSE_ON_EXEC;
const DIRECTORY_FLAGS = BASE_FLAGS | constants.O_DIRECTORY;

function confinementWorks(openBeneath) {
  const directory = realpathSync(tmpdir());
  const parent = openSync(path.dirname(directory), DIRECTORY_FLAGS);
  try {
    const root = openSync(directory, DIRECTORY_FLAGS);
    try {
      const inside = openBeneath(root, '.', DIRECTORY_FLAGS);
      if (inside < 0) return false;
      closeSync(inside);
      const outside = openBeneath(root, '..', DIRECTORY_FLAGS);
      if (outside < 0) return true;
      closeSync(outside);
      return false;
    } finally {
      closeSync(root);
    }
  } finally {
    closeSync(parent);
  }
}

export async function loadRootedFiles() {
  const linuxSupported = process.platform === 'linux' && ['x64', 'arm64'].includes(process.arch);
  if (!process.versions.bun || (!IS_DARWIN && !linuxSupported)) return null;
  const ffi = await import('bun:ffi').catch(() => null);
  if (!ffi) return null;
  const { dlopen, FFIType } = ffi;
  const { i32, i64, cstring, ptr } = FFIType;
  const libraries = IS_DARWIN ? ['/usr/lib/libSystem.B.dylib'] : ['libc.so.6', 'libc.so'];
  const signature = IS_DARWIN
    ? { openat: { args: [i32, cstring, i32], returns: i32 } }
    : { syscall: { args: [i64, i32, cstring, ptr, i64], returns: i64 } };
  for (const library of libraries) {
    let libc;
    try {
      libc = dlopen(library, signature);
      const openBeneath = IS_DARWIN
        // XNU fcntl.h: O_RESOLVE_BENEATH | O_NOFOLLOW_ANY.
        ? (fd, relative, flags) => libc.symbols.openat(fd, Buffer.from(`${relative}\0`), flags | 0x20001000)
        : (fd, relative, flags) => {
          // Linux openat2(2), x64/arm64 ABI: struct open_how and RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS.
          const how = Buffer.alloc(24);
          how.writeBigUInt64LE(BigInt(flags), 0);
          how.writeBigUInt64LE(0xcn, 16);
          return Number(libc.symbols.syscall(437n, fd, Buffer.from(`${relative}\0`), how, 24n));
        };
      if (confinementWorks(openBeneath)) return openBeneath;
    } catch {
      // Do not offer checkout reads if the runtime cannot open beneath a directory.
    }
    libc?.close();
  }
  return null;
}

export function openWithin(openBeneath, parent, relative, directory = false) {
  const components = relative.split(path.sep);
  if (components.some(part => !part || part === '.' || part === '..' || part.includes('\0'))) {
    throw new Error('Invalid checkout-relative path.');
  }
  const opened = openBeneath(parent, relative, directory ? DIRECTORY_FLAGS : BASE_FLAGS);
  if (opened < 0) throw new Error('Could not open path within the checkout.');
  return opened;
}

export function openCheckout(openBeneath, root) {
  const filesystemRoot = path.parse(root).root;
  const base = openSync(filesystemRoot, DIRECTORY_FLAGS);
  if (root === filesystemRoot) return base;
  try {
    return openWithin(openBeneath, base, path.relative(filesystemRoot, root), true);
  } finally {
    closeSync(base);
  }
}
