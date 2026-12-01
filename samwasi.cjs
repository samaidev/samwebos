/**
 * SamWASI — 自研 WASI Runtime (JavaScript)
 * 
 * 在浏览器中执行 WASM 二进制，实现真实编译和运行。
 * 支持 WASI snapshot_preview1 接口子集。
 * 
 * 核心模块：
 * 1. WASIHost — WASI 系统调用实现 (fd_write, fd_read, args_get, etc.)
 * 2. WASIRunner — 加载/实例化 WASM 模块并执行
 * 3. VirtualFS — 虚拟文件系统 (内存映射)
 * 4. GoCompiler — Go 源码 → WASM 二进制 编译器
 */

// ═══════════════════════════════════════════════════════════════
// Module: VirtualFS — 虚拟文件系统
// ═══════════════════════════════════════════════════════════════

function VirtualFS() {
  this.files = {};
  this.fds = { 0: { path: '/dev/stdin', mode: 'r', offset: 0 }, 1: { path: '/dev/stdout', mode: 'w', offset: 0 }, 2: { path: '/dev/stderr', mode: 'w', offset: 0 } };
  this.nextFd = 3;
}

VirtualFS.prototype.write = function(path, data) {
  if (typeof data === 'string') data = new TextEncoder().encode(data);
  this.files[path] = { content: data, mtime: Date.now() };
};

VirtualFS.prototype.read = function(path) {
  var f = this.files[path];
  if (!f) return null;
  return f.content;
};

VirtualFS.prototype.exists = function(path) {
  return path in this.files;
};

VirtualFS.prototype.open = function(path, mode) {
  var fd = this.nextFd++;
  this.fds[fd] = { path: path, mode: mode || 'r', offset: 0 };
  return fd;
};

VirtualFS.prototype.close = function(fd) {
  delete this.fds[fd];
};

VirtualFS.prototype.readFd = function(fd, len) {
  var info = this.fds[fd];
  if (!info) return null;
  var content = this.files[info.path] ? this.files[info.path].content : new Uint8Array(0);
  var start = info.offset;
  var slice = content.slice(start, start + len);
  info.offset += slice.length;
  return slice;
};

VirtualFS.prototype.writeFd = function(fd, data) {
  var info = this.fds[fd];
  if (!info) return 0;
  if (fd === 1 || fd === 2) return data.length; // stdout/stderr
  var existing = this.files[info.path] ? this.files[info.path].content : new Uint8Array(0);
  var merged = new Uint8Array(existing.length + data.length);
  merged.set(existing);
  merged.set(data, existing.length);
  this.files[info.path] = { content: merged, mtime: Date.now() };
  return data.length;
};

VirtualFS.prototype.listDir = function(dir) {
  var result = [];
  for (var path in this.files) {
    if (path.indexOf(dir) === 0) {
      var rest = path.substring(dir.length);
      if (rest[0] === '/') rest = rest.substring(1);
      if (rest.indexOf('/') === -1) result.push(rest);
    }
  }
  return result;
};

// ═══════════════════════════════════════════════════════════════
// Module: WASIHost — WASI 系统调用实现
// ═══════════════════════════════════════════════════════════════

function WASIHost(opts) {
  opts = opts || {};
  this.fs = opts.fs || new VirtualFS();
  this.args = opts.args || [];
  this.env = opts.env || {};
  this.exitCode = 0;
    this.preopenedDirs = opts.preopenedDirs || { 3: '/' };
    this.openFiles = {};
  this.stdout = '';
  this.stderr = '';
}

// WASI error codes
WASIHost.ERRNO = {
  SUCCESS: 0, BADF: 8, FAULT: 21, INVAL: 28, NOSYS: 52, ISDIR: 31, NOENT: 44
};

WASIHost.prototype.getImports = function() {
  var self = this;
  var memory = null;

  function getMemory(inst) {
    if (!memory) memory = inst.exports.memory;
    return memory;
  }

  function readStr(mem, ptr, len) {
    var arr = new Uint8Array(mem.buffer, ptr, len);
    return new TextDecoder().decode(arr);
  }

  function writeStr(mem, ptr, str) {
    var arr = new TextEncoder().encode(str);
    var view = new Uint8Array(mem.buffer, ptr, arr.length);
    view.set(arr);
    return arr.length;
  }

  function readU32(mem, ptr) {
    return new DataView(mem.buffer).getUint32(ptr, true);
  }

  function writeU32(mem, ptr, val) {
    new DataView(mem.buffer).setUint32(ptr, val, true);
  }

  return {
    'wasi_snapshot_preview1': {
      // fd_write(fd, iovs_ptr, iovs_len, nwritten_ptr) -> errno
      fd_write: function(fd, iovsPtr, iovsLen, nwrittenPtr) {
        var mem = getMemory(self.instance);
        var view = new DataView(mem.buffer);
        var totalWritten = 0;

        for (var i = 0; i < iovsLen; i++) {
          var iovPtr = iovsPtr + i * 8;
          var bufPtr = view.getUint32(iovPtr, true);
          var bufLen = view.getUint32(iovPtr + 4, true);
          var buf = new Uint8Array(mem.buffer, bufPtr, bufLen);
          var str = new TextDecoder().decode(buf);

          if (fd === 1) {
            self.stdout += str;
            if (self.onStdout) self.onStdout(str);
          } else if (fd === 2) {
            self.stderr += str;
            if (self.onStderr) self.onStderr(str);
          } else {
            totalWritten += self.fs.writeFd(fd, buf);
            continue;
          }
          totalWritten += bufLen;
        }

        writeU32(mem, nwrittenPtr, totalWritten);
        return WASIHost.ERRNO.SUCCESS;
      },

      // fd_read(fd, iovs_ptr, iovs_len, nread_ptr) -> errno
      fd_read: function(fd, iovsPtr, iovsLen, nreadPtr) {
        var mem = getMemory(self.instance);
        var view = new DataView(mem.buffer);
        var totalRead = 0;

        for (var i = 0; i < iovsLen; i++) {
          var iovPtr = iovsPtr + i * 8;
          var bufPtr = view.getUint32(iovPtr, true);
          var bufLen = view.getUint32(iovPtr + 4, true);
          var data = self.fs.readFd(fd, bufLen);
          if (!data || data.length === 0) break; // EOF
          var buf = new Uint8Array(mem.buffer, bufPtr, bufLen);
          buf.set(data);
          totalRead += data.length;
          if (data.length < bufLen) break; // partial read = done
        }

        writeU32(mem, nreadPtr, totalRead);
        return WASIHost.ERRNO.SUCCESS;
      },

      // fd_close(fd) -> errno
      fd_close: function(fd) {
        self.fs.close(fd);
        return WASIHost.ERRNO.SUCCESS;
      },

      // fd_seek(fd, offset, whence, newoffset_ptr) -> errno
      fd_seek: function(fd, offset, whence, newoffsetPtr) {
        var mem = getMemory(self.instance);
        var info = self.fs.fds[fd];
        if (!info) return WASIHost.ERRNO.BADF;
        if (whence === 0) info.offset = offset;
        else if (whence === 1) info.offset += offset;
        else if (whence === 2) {
          var content = self.fs.files[info.path];
          info.offset = (content ? content.content.length : 0) + offset;
        }
        // Write 64-bit new offset (we only use low 32 bits)
        writeU32(mem, newoffsetPtr, info.offset);
        writeU32(mem, newoffsetPtr + 4, 0);
        return WASIHost.ERRNO.SUCCESS;
      },

      // environ_sizes_get(count_ptr, buf_size_ptr) -> errno
      environ_sizes_get: function(countPtr, bufSizePtr) {
        var mem = getMemory(self.instance);
        var count = 0;
        var bufSize = 0;
        for (var k in self.env) {
          count++;
          bufSize += (k + '=' + self.env[k] + '\0').length;
        }
        writeU32(mem, countPtr, count);
        writeU32(mem, bufSizePtr, bufSize);
        return WASIHost.ERRNO.SUCCESS;
      },

      // environ_get(environ_ptr, buf_ptr) -> errno
      environ_get: function(environPtr, bufPtr) {
        var mem = getMemory(self.instance);
        var view = new DataView(mem.buffer);
        var envArr = [];
        var offset = 0;
        for (var k in self.env) {
          var entry = k + '=' + self.env[k] + '\0';
          envArr.push({ str: entry, offset: offset });
          offset += entry.length;
        }
        // Write string data
        var curBufPtr = bufPtr;
        for (var i = 0; i < envArr.length; i++) {
          writeStr(mem, curBufPtr, envArr[i].str);
          writeU32(mem, environPtr + i * 4, curBufPtr);
          curBufPtr += envArr[i].str.length;
        }
        return WASIHost.ERRNO.SUCCESS;
      },

      // args_sizes_get(count_ptr, buf_size_ptr) -> errno
      args_sizes_get: function(countPtr, bufSizePtr) {
        var mem = getMemory(self.instance);
        var bufSize = 0;
        for (var i = 0; i < self.args.length; i++) {
          bufSize += (self.args[i] + '\0').length;
        }
        writeU32(mem, countPtr, self.args.length);
        writeU32(mem, bufSizePtr, bufSize);
        return WASIHost.ERRNO.SUCCESS;
      },

      // args_get(argv_ptr, buf_ptr) -> errno
      args_get: function(argvPtr, bufPtr) {
        var mem = getMemory(self.instance);
        var curBufPtr = bufPtr;
        for (var i = 0; i < self.args.length; i++) {
          var str = self.args[i] + '\0';
          writeStr(mem, curBufPtr, str);
          writeU32(mem, argvPtr + i * 4, curBufPtr);
          curBufPtr += str.length;
        }
        return WASIHost.ERRNO.SUCCESS;
      },

      // proc_exit(rval)
      proc_exit: function(rval) {
        self.exitCode = rval;
        throw new Error('__wasi_proc_exit__');
      },

      // clock_time_get(clock_id, precision, time_ptr) -> errno
      clock_time_get: function(clockId, precision, timePtr) {
        var mem = getMemory(self.instance);
        var now = BigInt(Date.now()) * BigInt(1000000); // ns
        var view = new DataView(mem.buffer);
        view.setBigUint64(timePtr, now, true);
        return WASIHost.ERRNO.SUCCESS;
      },

      // random_get(buf_ptr, buf_len) -> errno
      random_get: function(bufPtr, bufLen) {
        var mem = getMemory(self.instance);
        var buf = new Uint8Array(mem.buffer, bufPtr, bufLen);
        for (var i = 0; i < bufLen; i++) buf[i] = Math.floor(Math.random() * 256);
        return WASIHost.ERRNO.SUCCESS;
      },

      // fd_fdstat_get(fd, stat_ptr) -> errno
      fd_fdstat_get: function(fd, statPtr) {
        var mem = getMemory(self.instance);
        var view = new DataView(mem.buffer);
        // fs_type=0, flags=0, rights_base=0, rights_inheriting=0
        for (var i = 0; i < 24; i++) view.setUint8(statPtr + i, 0);
        return WASIHost.ERRNO.SUCCESS;
      },

      // path_open(dir_fd, dir_flags, path_ptr, path_len, oflags, rights_base, rights_inheriting, fd_flags, fd_ptr) -> errno
      path_open: function(dirFd, dirFlags, pathPtr, pathLen, oflags, rightsBase, rightsInh, fdFlags, fdPtr) {
        var mem = getMemory(self.instance);
        var path = readStr(mem, pathPtr, pathLen);
        var mode = (oflags & 1) ? 'w' : 'r';
        var fd = self.fs.open(path, mode);
        var view = new DataView(mem.buffer);
        view.setUint32(fdPtr, fd, true);
        return WASIHost.ERRNO.SUCCESS;
      },

      // path_unlink(dir_fd, path_ptr, path_len) -> errno
      path_unlink: function(dirFd, pathPtr, pathLen) {
        var mem = getMemory(self.instance);
        var path = readStr(mem, pathPtr, pathLen);
        delete self.fs.files[path];
        return WASIHost.ERRNO.SUCCESS;
      },

      // sched_yield() -> errno
      sched_yield: function() {
        return WASIHost.ERRNO.SUCCESS;
      },

      // poll_oneoff(in_ptr, out_ptr, nsubscriptions, nevents_ptr) -> errno
      poll_oneoff: function(inPtr, outPtr, nsubs, neventsPtr) {
        var mem = getMemory(self.instance);
        // Return 0 events — nothing to poll
        writeU32(mem, neventsPtr, 0);
        return WASIHost.ERRNO.SUCCESS;
      },

      // fd_fdstat_set_flags(fd, fdflags) -> errno
      fd_fdstat_set_flags: function(fd, fdflags) {
        // We don't enforce flags, just succeed
        return WASIHost.ERRNO.SUCCESS;
      },

      // fd_prestat_get(fd, prestat_ptr) -> errno
      // Go runtime probes fd 3,4,5... looking for preopened dirs
      // Return EBADF for all — we have no preopened dirs
      fd_prestat_get: function(fd, prestatPtr) {
        return WASIHost.ERRNO.BADF;
      },

      // fd_prestat_dir_name(fd, path_ptr, path_len_ptr) -> errno
      fd_prestat_dir_name: function(fd, pathPtr, pathLenPtr) {
        return WASIHost.ERRNO.BADF;
      },

      // fd_readdir(fd, buf_ptr, buf_len, cookie, bufused_ptr) -> errno
      fd_readdir: function(fd, bufPtr, bufLen, cookie, bufusedPtr) {
        var mem = getMemory(self.instance);
        writeU32(mem, bufusedPtr, 0);
        return WASIHost.ERRNO.SUCCESS;
      },

      // fd_sync(fd) -> errno
      fd_sync: function(fd) {
        return WASIHost.ERRNO.SUCCESS;
      },

      // fd_datasync(fd) -> errno
      fd_datasync: function(fd) {
        return WASIHost.ERRNO.SUCCESS;
      },

      // fd_allocate(fd, offset, len) -> errno
      fd_allocate: function(fd, offset, len) {
        return WASIHost.ERRNO.SUCCESS;
      },

      // path_create_directory(dir_fd, path_ptr, path_len) -> errno
      path_create_directory: function(dirFd, pathPtr, pathLen) {
        var mem = getMemory(self.instance);
        var path = readStr(mem, pathPtr, pathLen);
        self.fs.mkdir(path);
        return WASIHost.ERRNO.SUCCESS;
      },

      // path_remove_directory(dir_fd, path_ptr, path_len) -> errno
      path_remove_directory: function(dirFd, pathPtr, pathLen) {
        var mem = getMemory(self.instance);
        var path = readStr(mem, pathPtr, pathLen);
        self.fs.rm(path);
        return WASIHost.ERRNO.SUCCESS;
      },

      // path_rename(old_dir_fd, old_path_ptr, old_path_len, new_dir_fd, new_path_ptr, new_path_len) -> errno
      path_rename: function(oldDirFd, oldPathPtr, oldPathLen, newDirFd, newPathPtr, newPathLen) {
        var mem = getMemory(self.instance);
        var oldPath = readStr(mem, oldPathPtr, oldPathLen);
        var newPath = readStr(mem, newPathPtr, newPathLen);
        var data = self.fs.read(oldPath);
        if (data) {
          self.fs.write(newPath, new TextDecoder().decode(data));
          self.fs.rm(oldPath);
        }
        return WASIHost.ERRNO.SUCCESS;
      },

      // path_filestat_get(dir_fd, flags, path_ptr, path_len, stat_ptr) -> errno
      path_filestat_get: function(dirFd, flags, pathPtr, pathLen, statPtr) {
        var mem = getMemory(self.instance);
        var view = new DataView(mem.buffer);
        var path = readStr(mem, pathPtr, pathLen);
        // 64-bit size at offset 0, 0 for everything else
        var data = self.fs.read(path);
        var size = data ? BigInt(data.length) : BigInt(0);
        view.setBigUint64(statPtr, size, true);
        for (var i = 8; i < 64; i++) view.setUint8(statPtr + i, 0);
        return WASIHost.ERRNO.SUCCESS;
      },

      // fd_filestat_get(fd, stat_ptr) -> errno
      fd_filestat_get: function(fd, statPtr) {
        var mem = getMemory(self.instance);
        var view = new DataView(mem.buffer);
        for (var i = 0; i < 64; i++) view.setUint8(statPtr + i, 0);
        return WASIHost.ERRNO.SUCCESS;
      },

      // fd_filestat_set_size(fd, size) -> errno
      fd_filestat_set_size: function(fd, size) {
        return WASIHost.ERRNO.SUCCESS;
      },

      // fd_readlink(fd, path_ptr, path_len, buf_ptr, buf_len, nread_ptr) -> errno
      fd_readlink: function(fd, pathPtr, pathLen, bufPtr, bufLen, nreadPtr) {
        var mem = getMemory(self.instance);
        writeU32(mem, nreadPtr, 0);
        return WASIHost.ERRNO.SUCCESS;
      },

      // path_symlink(old_path_ptr, old_path_len, dir_fd, new_path_ptr, new_path_len) -> errno
      path_symlink: function(oldPathPtr, oldPathLen, dirFd, newPathPtr, newPathLen) {
        return WASIHost.ERRNO.SUCCESS;
      },

      // path_link(old_dir_fd, old_path_ptr, old_path_len, new_dir_fd, new_path_ptr, new_path_len) -> errno
      path_link: function(oldDirFd, oldPathPtr, oldPathLen, newDirFd, newPathPtr, newPathLen) {
        return WASIHost.ERRNO.SUCCESS;
      },

      // clock_res_get(clock_id, resolution_ptr) -> errno
      clock_res_get: function(clockId, resolutionPtr) {
        var mem = getMemory(self.instance);
        var view = new DataView(mem.buffer);
        view.setBigUint64(resolutionPtr, BigInt(1), true); // 1ns resolution
        return WASIHost.ERRNO.SUCCESS;
      },

      // proc_raise(sig) -> errno
      proc_raise: function(sig) {
        return WASIHost.ERRNO.SUCCESS;
      },

      // fd_pread(fd, iovs_ptr, iovs_len, offset, nread_ptr) -> errno
      fd_pread: function(fd, iovsPtr, iovsLen, offset, nreadPtr) {
        return self._fd_read(fd, iovsPtr, iovsLen, nreadPtr, offset);
      },

      // fd_pwrite(fd, iovs_ptr, iovs_len, offset, nwritten_ptr) -> errno
      fd_pwrite: function(fd, iovsPtr, iovsLen, offset, nwrittenPtr) {
        return self._fd_write(fd, iovsPtr, iovsLen, nwrittenPtr, offset);
      },

      // fd_filestat_set_times(fd, atim, mtim, fstflags) -> errno
      fd_filestat_set_times: function(fd, atim, mtim, fstflags) {
        return WASIHost.ERRNO.SUCCESS;
      },

      // path_readlink(dir_fd, path_ptr, path_len, buf_ptr, buf_len, nread_ptr) -> errno
      path_readlink: function(dirFd, pathPtr, pathLen, bufPtr, bufLen, nreadPtr) {
        var mem = getMemory(self.instance);
        var view = new DataView(mem.buffer);
        view.setUint32(nreadPtr, 0, true);
        return WASIHost.ERRNO.SUCCESS;
      },

      // path_unlink_file(dir_fd, path_ptr, path_len) -> errno
      path_unlink_file: function(dirFd, pathPtr, pathLen) {
        var mem = getMemory(self.instance);
        var path = readString(mem, pathPtr, pathLen);
        var fullPath = self._resolvePath(dirFd, path);
        if (self.fs.files[fullPath]) {
          delete self.fs.files[fullPath];
          return WASIHost.ERRNO.SUCCESS;
        }
        return WASIHost.ERRNO.NOENT;
      },

      // path_filestat_set_times(dir_fd, flags, path_ptr, path_len, atim, mtim, fstflags) -> errno
      path_filestat_set_times: function(dirFd, flags, pathPtr, pathLen, atim, mtim, fstflags) {
        return WASIHost.ERRNO.SUCCESS;
      },

      // sock_accept(fd, flags, fd_ptr) -> errno
      sock_accept: function(fd, flags, fdPtr) {
        return WASIHost.ERRNO.NOSYS;
      },

      // sock_shutdown(fd, how) -> errno
      sock_shutdown: function(fd, how) {
        return WASIHost.ERRNO.NOSYS;
      },

      // fd_fdstat_set_rights(fd, rights_base, rights_inheriting) -> errno
      fd_fdstat_set_rights: function(fd, rightsBase, rightsInh) {
        return WASIHost.ERRNO.SUCCESS;
      },

      // fd_renumber(fd, to_fd) -> errno
      fd_renumber: function(fd, toFd) {
        self.fds[toFd] = self.fds[fd];
        delete self.fds[fd];
        return WASIHost.ERRNO.SUCCESS;
      },

      // fd_advise(fd, offset, len, advice) -> errno
      fd_advise: function(fd, offset, len, advice) {
        return WASIHost.ERRNO.SUCCESS;
      },

      // fd_fdadvise alias
      fd_fdadvise: function(fd, offset, len, advice) {
        return WASIHost.ERRNO.SUCCESS;
      },
    }
  };
};


// Helper: resolve path relative to dir fd
WASIHost.prototype._resolvePath = function(dirFd, path) {
  if (path.charAt(0) === '/') return path;
  // For preopened dirs, resolve relative to the dir path
  var dir = this.preopenedDirs[dirFd];
  if (dir) return dir + '/' + path;
  return '/' + path;
};

// Helper: fd_read with optional offset (for pread)
WASIHost.prototype._fd_read = function(fd, iovsPtr, iovsLen, nreadPtr, offset) {
  var mem = getMemory(this.instance);
  var view = new DataView(mem.buffer);
  var file = this.fs.files['/dev/stdin'];
  if (fd === 0 && file) {
    var data = file.content || new Uint8Array(0);
    var start = offset !== undefined ? offset : (file.offset || 0);
    var totalRead = 0;
    for (var i = 0; i < iovsLen; i++) {
      var iovPtr = iovsPtr + i * 8;
      var bufPtr = view.getUint32(iovPtr, true);
      var bufLen = view.getUint32(iovPtr + 4, true);
      var toRead = Math.min(bufLen, data.length - start - totalRead);
      if (toRead <= 0) break;
      new Uint8Array(mem.buffer, bufPtr, toRead).set(data.subarray(start + totalRead, start + totalRead + toRead));
      totalRead += toRead;
    }
    if (offset === undefined) file.offset = (file.offset || 0) + totalRead;
    view.setUint32(nreadPtr, totalRead, true);
    return WASIHost.ERRNO.SUCCESS;
  }
  // Regular file read
  var f = this.fs.files['/dev/fd/' + fd] || this.openFiles[fd];
  if (f && f.content) {
    var fdata = f.content;
    var fstart = offset !== undefined ? offset : (f.offset || 0);
    var totalRead = 0;
    for (var i = 0; i < iovsLen; i++) {
      var iovPtr = iovsPtr + i * 8;
      var bufPtr = view.getUint32(iovPtr, true);
      var bufLen = view.getUint32(iovPtr + 4, true);
      var toRead = Math.min(bufLen, fdata.length - fstart - totalRead);
      if (toRead <= 0) break;
      new Uint8Array(mem.buffer, bufPtr, toRead).set(fdata.subarray(fstart + totalRead, fstart + totalRead + toRead));
      totalRead += toRead;
    }
    if (offset === undefined) f.offset = (f.offset || 0) + totalRead;
    view.setUint32(nreadPtr, totalRead, true);
    return WASIHost.ERRNO.SUCCESS;
  }
  view.setUint32(nreadPtr, 0, true);
  return WASIHost.ERRNO.SUCCESS;
};

// Helper: fd_write with optional offset (for pwrite)
WASIHost.prototype._fd_write = function(fd, iovsPtr, iovsLen, nwrittenPtr, offset) {
  var mem = getMemory(this.instance);
  var view = new DataView(mem.buffer);
  var totalWritten = 0;
  for (var i = 0; i < iovsLen; i++) {
    var iovPtr = iovsPtr + i * 8;
    var bufPtr = view.getUint32(iovPtr, true);
    var bufLen = view.getUint32(iovPtr + 4, true);
    var buf = new Uint8Array(mem.buffer, bufPtr, bufLen);
    var str = new TextDecoder().decode(buf);
    if (fd === 1) this.stdout += str;
    else if (fd === 2) this.stderr += str;
    else {
      // Write to file
      var f = this.openFiles[fd];
      if (f) {
        if (!f.content) f.content = new Uint8Array(0);
        var existing = f.content;
        var start = offset !== undefined ? offset : (f.offset || existing.length);
        var newContent = new Uint8Array(Math.max(existing.length, start + bufLen));
        newContent.set(existing);
        newContent.set(buf, start);
        f.content = newContent;
        if (offset === undefined) f.offset = start + bufLen;
      }
    }
    totalWritten += bufLen;
  }
  view.setUint32(nwrittenPtr, totalWritten, true);
  return WASIHost.ERRNO.SUCCESS;
};

// ═══════════════════════════════════════════════════════════════
// Module: WASIRunner — 加载和执行 WASM 模块
// ═══════════════════════════════════════════════════════════════

function WASIRunner() {
  this.wasi = null;
  this.instance = null;
}

/**
 * Run a WASM binary with given args and filesystem.
 * @param {ArrayBuffer} wasmBinary - WASM binary data
 * @param {Object} opts - { args: [], env: {}, fs: VirtualFS, onStdout: fn, onStderr: fn }
 * @returns {Promise<{exitCode: number, stdout: string, stderr: string}>}
 */
WASIRunner.prototype.run = async function(wasmBinary, opts) {
  opts = opts || {};
  this.wasi = new WASIHost({
    args: opts.args || [],
    env: opts.env || {},
    fs: opts.fs || new VirtualFS()
  });
  this.wasi.onStdout = opts.onStdout;
  this.wasi.onStderr = opts.onStderr;

  // Set up stdin: write stdin data to /dev/stdin in the virtual filesystem
  if (opts.stdin) {
    var stdinBytes = new TextEncoder().encode(opts.stdin);
    this.wasi.fs.files['/dev/stdin'] = { content: stdinBytes, mtime: Date.now() };
  }

  var imports = this.wasi.getImports();
  // Also provide Go's wasm_exec.js support imports if needed
  imports['go'] = {
    'runtime.wasmExit': function(code) { throw new Error('__go_exit__:' + code); },
    'runtime.wasmWrite': function(fd, bufPtr, len) {
      var mem = this.instance.exports.memory;
      var buf = new Uint8Array(mem.buffer, bufPtr, len);
      var str = new TextDecoder().decode(buf);
      if (fd === 1) this.wasi.stdout += str;
      else this.wasi.stderr += str;
    }.bind(this),
    'runtime.nanotime1': function() { return Date.now() * 1000000; },
    'runtime.walltime': function() { return BigInt(Date.now()) * BigInt(1000000); },
    'runtime.scheduleTimeoutEvent': function() {},
    'runtime.clearTimeoutEvent': function() {},
    'syscall/js.valueGet': function() { return 0; },
    'syscall/js.valueSet': function() {},
    'syscall/js.valueNew': function() { return 0; },
    'syscall/js.valueCall': function() { return 0; },
    'syscall/js.valueIndex': function() { return 0; },
    'syscall/js.valueSetIndex': function() {},
    'syscall/js.valueLength': function() { return 0; },
    'syscall/js.valuePrepareString': function() { return 0; },
    'syscall/js.valueLoadString': function() {},
    'syscall/js.stringVal': function() { return 0; },
    'syscall/js.funcOf': function() { return 0; },
  };

  var module = await WebAssembly.compile(wasmBinary);
  this.instance = await WebAssembly.instantiate(module, imports);
  this.wasi.instance = this.instance;

  try {
    if (this.instance.exports._start) {
      this.instance.exports._start();
    } else if (this.instance.exports.__wasm_call_ctors) {
      this.instance.exports.__wasm_call_ctors();
    }
  } catch (e) {
    if (e.message === '__wasi_proc_exit__') {
      // Normal exit via proc_exit
    } else if (e.message && e.message.indexOf('__go_exit__') === 0) {
      // Go exit
      this.wasi.exitCode = parseInt(e.message.split(':')[1]) || 0;
    } else {
      throw e;
    }
  }

  return {
    exitCode: this.wasi.exitCode,
    stdout: this.wasi.stdout,
    stderr: this.wasi.stderr
  };
};

// ═══════════════════════════════════════════════════════════════
// Module: GoCompiler — Go 源码 → WASM 编译器
// ═══════════════════════════════════════════════════════════════

function GoCompiler() {
  this.runner = new WASIRunner();
  this.gowasmBinary = null; // gowasm.wasm binary (loaded from CDN/release)
}

/**
 * Load the Go WASM compiler binary.
 * @param {string} url - URL to gowasm.wasm
 */
GoCompiler.prototype.load = async function(url) {
  var resp = await fetch(url);
  this.gowasmBinary = await resp.arrayBuffer();
};

/**
 * Compile a Go source file to WASM.
 * @param {string} source - Go source code
 * @param {string} filename - source filename (e.g. "main.go")
 * @param {Object} opts - { target: 'wasm'|'windows', outputFile: string }
 * @returns {Promise<{ok: boolean, wasm?: ArrayBuffer, output?: string, error?: string}>}
 */
GoCompiler.prototype.compile = async function(source, filename, opts) {
  opts = opts || {};
  var target = opts.target || 'wasm';
  var outputFile = opts.outputFile || 'a.out';

  if (!this.gowasmBinary) {
    return { ok: false, error: 'Go compiler not loaded. Call load() first.' };
  }

  // Set up virtual filesystem with source file
  var fs = new VirtualFS();
  fs.write('/' + filename, source);

  // Prepare args for gowasm
  var args = ['gowasm', 'compile', '/' + filename, '-o', '/' + outputFile];
  if (target === 'windows') {
    args.push('--target=windows');
  }

  try {
    var result = await this.runner.run(this.gowasmBinary, {
      args: args,
      fs: fs,
      env: { 'GOWASM_TARGET': target }
    });

    if (result.exitCode !== 0) {
      return { ok: false, error: result.stderr || 'Compilation failed', output: result.stdout };
    }

    // Read compiled binary from virtual FS
    var wasmBinary = fs.read('/' + outputFile);
    if (!wasmBinary) {
      return { ok: false, error: 'No output binary produced', output: result.stdout };
    }

    return {
      ok: true,
      wasm: wasmBinary.buffer ? wasmBinary.buffer : wasmBinary,
      output: result.stdout,
      stderr: result.stderr
    };
  } catch (e) {
    return { ok: false, error: e.message, output: '' };
  }
};

/**
 * Run a compiled WASM binary.
 * @param {ArrayBuffer} wasmBinary
 * @param {Object} opts - { args: [], env: {}, onStdout: fn, onStderr: fn }
 * @returns {Promise<{exitCode: number, stdout: string, stderr: string}>}
 */
GoCompiler.prototype.runWasm = async function(wasmBinary, opts) {
  return await this.runner.run(wasmBinary, opts || {});
};

// ═════════════════════════════════════════════ 调试器
// Module: WasmInspector — WASM 二进制解析器
// ═══════════════════════════════════════════════════════════════

function WasmInspector() {}

/**
 * Parse a WASM binary and return its structure.
 */
WasmInspector.prototype.parse = function(wasmBinary) {
  var bytes = new Uint8Array(wasmBinary);
  var view = new DataView(wasmBinary);
  var info = {
    magic: '',
    version: 0,
    sections: [],
    exports: [],
    imports: [],
    functions: 0,
    memories: 0,
    isValid: false,
    size: bytes.length
  };

  // Check magic
  if (bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
    info.error = 'Invalid WASM magic';
    return info;
  }
  info.magic = 'asm';
  info.version = view.getUint32(4, true);
  info.isValid = true;

  // Parse sections
  var offset = 8;
  while (offset < bytes.length) {
    var sectionId = bytes[offset++];
    var sectionSize = readULEB128(bytes, offset);
    offset += sectionSize.bytesRead;
    var sectionData = { id: sectionId, size: sectionSize.value, offset: offset };

    switch (sectionId) {
      case 7: // Export
        var exportCount = readULEB128(bytes, offset);
        var pos = offset + exportCount.bytesRead;
        for (var i = 0; i < exportCount.value; i++) {
          var nameLen = readULEB128(bytes, pos);
          pos += nameLen.bytesRead;
          var name = '';
          for (var j = 0; j < nameLen.value; j++) {
            name += String.fromCharCode(bytes[pos++]);
          }
          var kind = bytes[pos++];
          var idx = readULEB128(bytes, pos);
          pos += idx.bytesRead;
          info.exports.push({ name: name, kind: kind, index: idx.value });
        }
        break;
      case 2: // Import
        var importCount = readULEB128(bytes, offset);
        var ipos = offset + importCount.bytesRead;
        for (var i = 0; i < importCount.value; i++) {
          var modLen = readULEB128(bytes, ipos);
          ipos += modLen.bytesRead;
          var modName = '';
          for (var j = 0; j < modLen.value; j++) modName += String.fromCharCode(bytes[ipos++]);
          var fnLen = readULEB128(bytes, ipos);
          ipos += fnLen.bytesRead;
          var fnName = '';
          for (var j = 0; j < fnLen.value; j++) fnName += String.fromCharCode(bytes[ipos++]);
          var ikind = bytes[ipos++];
          var iidx = readULEB128(bytes, ipos);
          ipos += iidx.bytesRead;
          info.imports.push({ module: modName, name: fnName, kind: ikind, index: iidx.value });
        }
        break;
      case 3: // Function
        var funcCount = readULEB128(bytes, offset);
        info.functions = funcCount.value;
        break;
      case 5: // Memory
        var memCount = readULEB128(bytes, offset);
        info.memories = memCount.value;
        break;
    }

    info.sections.push(sectionData);
    offset += sectionSize.value;
  }

  return info;
};

function readULEB128(bytes, offset) {
  var result = 0;
  var shift = 0;
  var bytesRead = 0;
  while (true) {
    var b = bytes[offset + bytesRead];
    bytesRead++;
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  return { value: result, bytesRead: bytesRead };
}

// ═══════════════════════════════════════════════════════════════
// Export to window
// ═══════════════════════════════════════════════════════════════

if (typeof window !== 'undefined') {
  window.SamWASI = {
    VirtualFS: VirtualFS,
    WASIHost: WASIHost,
    WASIRunner: WASIRunner,
    GoCompiler: GoCompiler,
    WasmInspector: WasmInspector,
    version: '0.1.0'
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { VirtualFS, WASIHost, WASIRunner, GoCompiler, WasmInspector };
}
