/* The locked header's MP3 glob trips -Wcomment. */
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wcomment"
#include "playable_mci.h"
#pragma GCC diagnostic pop
#include "playable_vfs.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum {
    MCI_OPEN = 0x803, MCI_CLOSE = 0x804, MCI_PLAY = 0x806,
    MCI_STOP = 0x808, MCI_PAUSE = 0x809, MCI_SET = 0x80d,
    MCI_SYSINFO = 0x810, MCI_STATUS = 0x814, MCI_RESUME = 0x855,
    MCI_FROM = 4, MCI_TRACK = 16, MCI_SET_TIME_FORMAT = 0x400,
    MCI_SYSINFO_QUANTITY = 0x100, MCI_SYSINFO_NAME = 0x200,
    MCI_SYSINFO_INSTALLNAME = 0x800,
    MCI_MODE_STOP = 525, MCI_MODE_PLAY = 526, MCI_MODE_PAUSE = 529,
    MCI_FORMAT_TMSF = 10, MCIERR_UNSUPPORTED_FUNCTION = 274
};

struct PlayableMci {
    uint32_t mode; /* zero while closed */
    uint32_t time_format, track_count, current_track, play_count;
    float volume;
    PlayableMusicCb cb;
    void *user;
};

PlayableMci *playable_mci_create(PlayableRuntime *rt) {
    PlayableMci *mci = calloc(1, sizeof *mci);
    if (!mci) return NULL;
    mci->volume = 1.0f;
    mci->track_count = 11;
    /* The highest numbered file includes the data track in the disc count. */
    if (rt && rt->vfs) {
        for (unsigned i = 17; i >= 2; --i) {
            char path[24];
            snprintf(path, sizeof path, "music/%u.mp3", i);
            uint32_t file = playable_vfs_fopen(rt->vfs, path, "rb");
            if (file) {
                playable_vfs_fclose(rt->vfs, file);
                mci->track_count = i;
                break;
            }
        }
    }
    return mci;
}

void playable_mci_destroy(PlayableMci *mci) {
    free(mci);
}

void playable_mci_set_track_count(PlayableMci *mci, uint32_t count) {
    mci->track_count = count;
}

void playable_mci_set_cb(PlayableMci *mci, PlayableMusicCb cb, void *user) {
    mci->cb = cb;
    mci->user = user;
}

void playable_mci_notify_ended(PlayableMci *mci) {
    if (mci && mci->mode) mci->mode = MCI_MODE_STOP;
}

static int active(const PlayableMci *mci) {
    return mci->mode == MCI_MODE_PLAY || mci->mode == MCI_MODE_PAUSE;
}

void playable_mci_stats(const PlayableMci *mci, uint32_t *track, int *playing,
                        int *paused, float *volume, uint32_t *count) {
    if (track) *track = mci->current_track;
    if (playing) *playing = active(mci);
    if (paused) *paused = mci->mode == MCI_MODE_PAUSE;
    if (volume) *volume = mci->volume;
    if (count) *count = mci->play_count;
}

static void emit(PlayableMci *mci, PlayableMusicCmd cmd) {
    if (mci->cb) mci->cb(mci->user, cmd, mci->current_track, mci->volume);
}

static void write_text(GuestMem *g, uint32_t dst, uint32_t size, const char *text) {
    if (!dst || !size) return;
    size_t n = strlen(text);
    if (n >= size) n = size - 1;
    g_write(g, dst, text, n);
    g_put_u8(g, dst + n, 0);
}

static uint32_t status(PlayableMci *mci, GuestMem *g, uint32_t flags, uint32_t p) {
    uint32_t current = mci->current_track ? mci->current_track : 2;
    switch (g_u32(g, p + 8)) {
    case 1: /* LENGTH */
        return mci->time_format == MCI_FORMAT_TMSF ? 0x300u : 180000u;
    case 2: /* POSITION: track start is the low byte of a TMSF value. */
        return (flags & MCI_TRACK ? g_u32(g, p + 12) : current) & 0xffu;
    case 3: return mci->track_count;
    case 4: return mci->mode ? mci->mode : MCI_MODE_STOP;
    case 5: /* MEDIA_PRESENT */
    case 7: return 1; /* READY */
    case 8: return current;
    case 0x4001: /* CDA_STATUS_TYPE_TRACK */
        return g_u32(g, p + 12) >= 2 ? 0x4002 : 0x4003;
    default: return 0;
    }
}

static uint32_t command(PlayableMci *mci, GuestMem *g, uint32_t msg,
                        uint32_t flags, uint32_t p) {
    switch (msg) {
    case MCI_SYSINFO: {
        uint32_t dst = g_u32(g, p + 4);
        if (flags & MCI_SYSINFO_QUANTITY) g_put_u32(g, dst, 1);
        else if (flags & (MCI_SYSINFO_NAME | MCI_SYSINFO_INSTALLNAME))
            write_text(g, dst, g_u32(g, p + 8), "cdaudio");
        break;
    }
    case MCI_OPEN:
    case MCI_CLOSE: {
        int stop = active(mci);
        mci->mode = msg == MCI_OPEN ? MCI_MODE_STOP : 0;
        if (msg == MCI_OPEN) g_put_u32(g, p + 4, 1);
        if (stop) emit(mci, PLAYABLE_MUSIC_STOP);
        break;
    }
    case MCI_SET:
        if (flags & MCI_SET_TIME_FORMAT) mci->time_format = g_u32(g, p + 4);
        break;
    case MCI_STATUS:
        g_put_u32(g, p + 4, status(mci, g, flags, p));
        break;
    case MCI_PLAY:
    case MCI_RESUME:
        if (msg == MCI_RESUME || (!(flags & MCI_FROM) && mci->mode == MCI_MODE_PAUSE)) {
            if (mci->mode == MCI_MODE_PAUSE) {
                mci->mode = MCI_MODE_PLAY;
                emit(mci, PLAYABLE_MUSIC_RESUME);
            }
            break;
        }
        if (flags & MCI_FROM) mci->current_track = g_u32(g, p + 4) & 0xffu;
        if (!mci->current_track) mci->current_track = 2;
        mci->mode = MCI_MODE_PLAY;
        ++mci->play_count;
        emit(mci, PLAYABLE_MUSIC_PLAY);
        break;
    case MCI_STOP:
        mci->mode = MCI_MODE_STOP;
        emit(mci, PLAYABLE_MUSIC_STOP);
        break;
    case MCI_PAUSE:
        if (mci->mode == MCI_MODE_PLAY) {
            mci->mode = MCI_MODE_PAUSE;
            emit(mci, PLAYABLE_MUSIC_PAUSE);
        }
        break;
    default:
        return MCIERR_UNSUPPORTED_FUNCTION;
    }
    return 0;
}

static int music_import(Cpu *c, PlayableRuntime *rt, const char *dll,
                        const char *sym, uint32_t site) {
    (void)dll;
    (void)site;
    PlayableMci *mci = rt->mci;
    if (!strcmp(sym, "mciSendCommandA")) {
        uint32_t result = command(mci, rt->g, playable_arg(c, 1),
                                  playable_arg(c, 2), playable_arg(c, 3));
        playable_ret_stdcall(c, result, 4);
    } else if (!strcmp(sym, "mciGetErrorStringA")) {
        uint32_t code = playable_arg(c, 0);
        const char *msg = code == MCIERR_UNSUPPORTED_FUNCTION ? "Unsupported MCI command"
                        : code ? "Unknown MCI error" : "No error";
        write_text(rt->g, playable_arg(c, 1), playable_arg(c, 2), msg);
        playable_ret_stdcall(c, 1, 3);
    } else if (!strcmp(sym, "auxGetNumDevs")) {
        playable_ret_stdcall(c, 1, 0);
    } else if (!strcmp(sym, "auxGetDevCapsA")) {
        /* Little-endian AUXCAPSA: szPname, wTechnology, dwSupport. */
        static const uint8_t caps[48] = {
            [8] = 'C', 'D', ' ', 'A', 'u', 'd', 'i', 'o', [40] = 1, [44] = 1
        };
        uint32_t dst = playable_arg(c, 1), size = playable_arg(c, 2);
        if (dst && size) g_write(rt->g, dst, caps, size < sizeof caps ? size : sizeof caps);
        playable_ret_stdcall(c, 0, 3);
    } else if (!strcmp(sym, "auxSetVolume")) {
        uint32_t v = playable_arg(c, 1);
        mci->volume = ((v & 0xffffu) + (v >> 16)) / (2.0f * 65535.0f);
        emit(mci, PLAYABLE_MUSIC_VOLUME);
        playable_ret_stdcall(c, 0, 2);
    } else {
        return 0;
    }
    return 1;
}

void playable_mci_register(PlayableRuntime *rt) {
    static const char *names[] = {
        "mciSendCommandA", "mciGetErrorStringA", "auxGetNumDevs",
        "auxGetDevCapsA", "auxSetVolume"
    };
    for (size_t i = 0; i < sizeof names / sizeof *names; ++i) {
        playable_iat_register(rt->dispatch, "win32.dll", names[i], music_import);
        playable_iat_register(rt->dispatch, "winmm.dll", names[i], music_import);
    }
}
