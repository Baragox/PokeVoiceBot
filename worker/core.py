"""Small libretro frontend for the mGBA core."""
import ctypes as C
import os
import struct

Environment = C.CFUNCTYPE(C.c_bool, C.c_uint, C.c_void_p)
Video = C.CFUNCTYPE(None, C.c_void_p, C.c_uint, C.c_uint, C.c_size_t)
Sample = C.CFUNCTYPE(None, C.c_int16, C.c_int16)
Audio = C.CFUNCTYPE(C.c_size_t, C.c_void_p, C.c_size_t)
Poll = C.CFUNCTYPE(None)
Input = C.CFUNCTYPE(C.c_int16, C.c_uint, C.c_uint, C.c_uint, C.c_uint)

GBA_STATE_BYTES = 0x61000
STATE_ENTRY = struct.Struct("<IIQ")
BATTERY_TAG = 2
IGNORED_TAG = 0xFFFFFFFF

BUTTONS = dict(B=0, SELECT=2, START=3, UP=4, DOWN=5, LEFT=6, RIGHT=7, A=8, L=10, R=11)
PIXELS = {0: ("rgb555le", 2), 1: ("bgr0", 4), 2: ("rgb565le", 2)}


def state_without_embedded_battery(state):
    """Keep the journal's writable battery image attached during state restore."""
    # mGBA raw states follow the fixed GBA block with a table of typed
    # extensions. Loading extension 2 in some cores redirects writes to a
    # temporary copy. The journal already restores those exact bytes in SRAM.
    if len(state) < GBA_STATE_BYTES or state[3] != 1:
        return None
    if len(state) == GBA_STATE_BYTES:
        return state
    entries = []
    cursor = GBA_STATE_BYTES
    for _ in range(64):
        if cursor + STATE_ENTRY.size > len(state):
            return None
        tag, size, offset = STATE_ENTRY.unpack_from(state, cursor)
        cursor += STATE_ENTRY.size
        if not tag:
            if size or offset:
                return None
            break
        entries.append((tag, size, offset))
    else:
        return None

    patched = bytearray(state)
    for index, (tag, size, offset) in enumerate(entries):
        if not size or offset != cursor or cursor + size > len(state):
            return None
        if tag == BATTERY_TAG:
            struct.pack_into("<I", patched, GBA_STATE_BYTES + index * STATE_ENTRY.size, IGNORED_TAG)
        cursor += size
    return bytes(patched) if cursor == len(state) else None


class GameInfo(C.Structure):
    _fields_ = [("path", C.c_char_p), ("data", C.c_void_p),
                ("size", C.c_size_t), ("meta", C.c_char_p)]


class SystemInfo(C.Structure):
    _fields_ = [("library_name", C.c_char_p), ("library_version", C.c_char_p),
                ("valid_extensions", C.c_char_p), ("need_fullpath", C.c_bool),
                ("block_extract", C.c_bool)]


class Geometry(C.Structure):
    _fields_ = [("width", C.c_uint), ("height", C.c_uint), ("max_width", C.c_uint),
                ("max_height", C.c_uint), ("aspect", C.c_float)]


class Timing(C.Structure):
    _fields_ = [("fps", C.c_double), ("sample_rate", C.c_double)]


class AvInfo(C.Structure):
    _fields_ = [("geometry", Geometry), ("timing", Timing)]


class Core:
    def __init__(self, library, rom, system_dir):
        self.api = C.CDLL(str(library))
        self._declare_functions()
        if self.api.retro_api_version() != 1:
            raise ValueError("This frontend requires libretro API version 1")
        info = SystemInfo()
        self.api.retro_get_system_info(C.byref(info))
        if not info.library_name or info.library_name.lower() != b"mgba":
            raise ValueError("CORE_PATH must point to the libretro mGBA core")
        self.version = (info.library_version or b"").decode(errors="replace")
        self.directory = os.fsencode(system_dir)
        self.rom_path = os.fsencode(rom)
        self.rom_bytes = rom.read_bytes()
        self.pixel_format = 0
        self.buttons = 0
        self.frame = None
        self.samples = bytearray()
        self.callback_error = None
        self.loaded = False
        self.callbacks = (Environment(self.environment), Video(self.video), Sample(self.sample),
                          Audio(self.audio), Poll(lambda: None), Input(self.input))
        self.api.retro_set_environment(self.callbacks[0])
        self.api.retro_set_video_refresh(self.callbacks[1])
        self.api.retro_set_audio_sample(self.callbacks[2])
        self.api.retro_set_audio_sample_batch(self.callbacks[3])
        self.api.retro_set_input_poll(self.callbacks[4])
        self.api.retro_set_input_state(self.callbacks[5])
        self.api.retro_init()
        try:
            rom_data = None if info.need_fullpath else C.cast(C.c_char_p(self.rom_bytes), C.c_void_p)
            game = GameInfo(self.rom_path, rom_data, len(self.rom_bytes) if rom_data else 0, None)
            self.loaded = self.api.retro_load_game(C.byref(game))
            if not self.loaded:
                raise ValueError("mGBA rejected the supplied GBA file")
            self.api.retro_set_controller_port_device(0, 1)
            av = AvInfo()
            self.api.retro_get_system_av_info(C.byref(av))
            self.fps = av.timing.fps
            self.sample_rate = round(av.timing.sample_rate)
            if not 55 <= self.fps <= 65 or not 8000 <= self.sample_rate <= 192000:
                raise ValueError("mGBA reported unsupported timing")
        except BaseException:
            self.close()
            raise

    def _declare_functions(self):
        signatures = {
            "api_version": (C.c_uint,),
            "get_system_info": (None, C.POINTER(SystemInfo)),
            "set_environment": (None, Environment),
            "set_video_refresh": (None, Video),
            "set_audio_sample": (None, Sample),
            "set_audio_sample_batch": (None, Audio),
            "set_input_poll": (None, Poll),
            "set_input_state": (None, Input),
            "init": (None,), "deinit": (None,), "unload_game": (None,), "run": (None,), "reset": (None,),
            "get_system_av_info": (None, C.POINTER(AvInfo)),
            "load_game": (C.c_bool, C.POINTER(GameInfo)),
            "set_controller_port_device": (None, C.c_uint, C.c_uint),
            "get_memory_data": (C.c_void_p, C.c_uint),
            "get_memory_size": (C.c_size_t, C.c_uint),
            "serialize_size": (C.c_size_t,),
            "serialize": (C.c_bool, C.c_void_p, C.c_size_t),
            "unserialize": (C.c_bool, C.c_void_p, C.c_size_t),
        }
        for name, (result, *args) in signatures.items():
            fn = getattr(self.api, "retro_" + name)
            fn.argtypes = args
            fn.restype = result

    def environment(self, command, data):
        command &= ~0x10000  # RETRO_ENVIRONMENT_EXPERIMENTAL
        if command in (3, 17) and data:  # GET_CAN_DUPE, GET_VARIABLE_UPDATE
            C.cast(data, C.POINTER(C.c_bool))[0] = command == 3
            return True
        if command in (9, 31) and data:  # GET_SYSTEM_DIRECTORY, GET_SAVE_DIRECTORY
            C.cast(data, C.POINTER(C.c_char_p))[0] = self.directory
            return True
        if command == 10 and data:  # SET_PIXEL_FORMAT
            pixel_format = C.cast(data, C.POINTER(C.c_int))[0]
            if pixel_format in PIXELS:
                self.pixel_format = pixel_format
                return True
        if command in (39, 52) and data:  # GET_LANGUAGE (English), GET_CORE_OPTIONS_VERSION
            C.cast(data, C.POINTER(C.c_uint))[0] = 0
            return True
        if command == 47 and data:  # GET_AUDIO_VIDEO_ENABLE
            C.cast(data, C.POINTER(C.c_int))[0] = 3
            return True
        return command in (11, 16, 35, 37, 51)  # descriptions, legacy options, geometry, bitmask

    def video(self, data, width, height, pitch):
        if not data:
            return
        name, bytes_per_pixel = PIXELS[self.pixel_format]
        if (width, height) != (240, 160) or not width * bytes_per_pixel <= pitch <= 4096:
            self.callback_error = ValueError("The core did not produce a 240 × 160 GBA framebuffer")
            return
        self.frame = (C.string_at(data, pitch * height), pitch, name, bytes_per_pixel)

    def sample(self, left, right):
        self.samples.extend(struct.pack("<hh", left, right))

    def audio(self, data, frames):
        self.samples.extend(C.string_at(data, frames * 4))
        return frames

    def input(self, port, device, index, key):
        if port != 0 or device != 1 or index != 0:
            return 0
        if key == 256:  # RETRO_DEVICE_ID_JOYPAD_MASK
            return self.buttons
        return int(key < 16 and bool(self.buttons & (1 << key)))

    def run(self, buttons):
        self.buttons = buttons
        self.samples.clear()
        self.api.retro_run()
        if self.callback_error:
            raise self.callback_error
        return self.frame, self.samples

    def battery(self):
        size = self.api.retro_get_memory_size(0)  # RETRO_MEMORY_SAVE_RAM
        address = self.api.retro_get_memory_data(0)
        return C.string_at(address, size) if address and size else b""

    def load_battery(self, data):
        size = self.api.retro_get_memory_size(0)
        address = self.api.retro_get_memory_data(0)
        if not data:
            return
        if not address or not 0 < len(data) <= size <= 1024 * 1024:
            raise ValueError(f"Battery save has {len(data)} bytes, core exposes {size}")
        C.memmove(address, data, len(data))

    def save_state(self):
        size = self.api.retro_serialize_size()
        if not 0 < size <= 8 * 1024 * 1024:
            return b""
        buffer = C.create_string_buffer(size)
        return buffer.raw if self.api.retro_serialize(buffer, size) else b""

    def load_state(self, state):
        state = state_without_embedded_battery(state)
        if state and self.api.retro_unserialize(state, len(state)):
            return True
        if state:
            self.api.retro_reset()
        return False

    def close(self):
        if self.loaded:
            self.api.retro_unload_game()
        self.api.retro_deinit()
