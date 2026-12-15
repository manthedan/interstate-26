#ifndef I76_PLAYABLE_VFS_H
#define I76_PLAYABLE_VFS_H
/* Locked Phase 1 ABI — Slice 1C: Writable Two-Layer Overlay VFS + Persistence.
 * Implemented by:
 *   - src/native/playable_vfs.c
 *   - web/native_worker/playable_idb.mjs
 *
 * Layering model:
 *   - base_dir    (read-only, e.g. "/assets"): user's GOG app/ files, NEVER mutated.
 *   - overlay_dir (writable,  e.g. "/overlay"): profiles, options, .vcf loadouts,
 *                 campaign saves, temp files.
 *   - Deleting a base file creates an in-memory & overlay tombstone so subsequent
 *     opens/FindFirstFileA report it absent without touching base_dir.
 *   - Windows paths ("C:\\I76\\foo", "D:\\smk\\bar", "addon\\vehscn.vcf", relative)
 *     normalize cleanly and resolve case-insensitively across overlay then base.
 */
#include "playable_dispatch.h"
#include <stddef.h>
#include <stdint.h>

typedef void (*PlayableVfsDirtyCb)(void *user, const char *rel_path, int deleted);

PlayableVfs *playable_vfs_create(
    GuestMem *g, PlayableHeap *heap,
    const char *base_dir, const char *overlay_dir);
void playable_vfs_destroy(PlayableVfs *v);

void playable_vfs_set_volume(PlayableVfs *v, const char *label, uint32_t serial);
void playable_vfs_set_dirty_cb(PlayableVfs *v, PlayableVfsDirtyCb cb, void *user);

/* Mark a relative path as deleted/tombstoned (used when hydrating tombstones
 * from IndexedDB before boot). */
void playable_vfs_add_tombstone(PlayableVfs *v, const char *rel_path);

/* Register all file/directory/mapping/volume Win32 + CRT imports on rt->dispatch:
 *   msvcrt.dll: fopen, fclose, fread, fwrite, fseek, ftell, fgetc, fgets, fputc,
 *               fputs, fprintf, fscanf, fflush, setvbuf, _open, _close, _read,
 *               _write, _lseek, _filelength, _unlink, _access, _stat, _mkdir,
 *               rename, _findfirst, _findnext, _findclose
 *   kernel32.dll: CreateFileA, ReadFile, WriteFile, SetFilePointer, GetFileSize,
 *                 CloseHandle (file/mapping handles — chains if unknown),
 *                 DeleteFileA, CopyFileA, SetFileAttributesA, GetFileTime,
 *                 CreateFileMappingA, MapViewOfFile, UnmapViewOfFile,
 *                 FindFirstFileA, FindNextFileA, FindClose,
 *                 GetDriveTypeA, GetLogicalDrives, GetLogicalDriveStringsA,
 *                 GetVolumeInformationA, GetCurrentDirectoryA
 */
void playable_vfs_register(PlayableRuntime *rt);

/* Direct C helpers usable by playable_crt.c / playable_win32.c / tests */
uint32_t playable_vfs_fopen(PlayableVfs *v, const char *win_path, const char *mode);
int playable_vfs_fclose(PlayableVfs *v, uint32_t guest_file);
uint32_t playable_vfs_fread(PlayableVfs *v, uint32_t dst_guest, uint32_t size, uint32_t count, uint32_t guest_file);
uint32_t playable_vfs_fwrite(PlayableVfs *v, uint32_t src_guest, uint32_t size, uint32_t count, uint32_t guest_file);
int playable_vfs_fseek(PlayableVfs *v, uint32_t guest_file, int32_t offset, int origin);
int32_t playable_vfs_ftell(PlayableVfs *v, uint32_t guest_file);
int playable_vfs_fgetc(PlayableVfs *v, uint32_t guest_file);
int playable_vfs_fputc(PlayableVfs *v, int ch, uint32_t guest_file);
int playable_vfs_fgets(PlayableVfs *v, uint32_t dst_guest, int max_count, uint32_t guest_file);
int playable_vfs_fputs(PlayableVfs *v, const char *str, uint32_t guest_file);
int playable_vfs_fflush(PlayableVfs *v, uint32_t guest_file);
int playable_vfs_unlink(PlayableVfs *v, const char *win_path);
int playable_vfs_rename(PlayableVfs *v, const char *old_win_path, const char *new_win_path);
int playable_vfs_close_handle(PlayableVfs *v, uint32_t handle); /* returns 1 if owned */
int playable_vfs_read_all(PlayableVfs *v, const char *win_path, uint8_t **out_buf, size_t *out_size);
/* Last mission file (*.msn, *.cbt, *.rac) opened for reading, or "". */
const char *playable_vfs_last_mission(const PlayableVfs *v);
uint32_t playable_vfs_mission_gen(const PlayableVfs *v);

#endif /* I76_PLAYABLE_VFS_H */
