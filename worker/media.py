"""Encode a continuous GBA feed as independently joinable fMP4 fragments."""
import struct
from fractions import Fraction

import av


KEYFRAME_INTERVAL = 3  # A joinable fragment about every 100 ms at 30 fps.


class FragmentSink:
    def __init__(self, emit):
        self.emit = emit
        self.buffer = bytearray()
        self.init = b""
        self.fragment = b""
        self.position = 0

    def tell(self):
        return self.position

    def writable(self):
        return True

    def write(self, data):
        self.position += len(data)
        self.buffer.extend(data)
        while len(self.buffer) >= 8:
            size, kind = struct.unpack_from(">I4s", self.buffer)
            if not 8 <= size <= 8 * 1024 * 1024:
                raise ValueError(f"Invalid MP4 box {kind!r}")
            if len(self.buffer) < size:
                break
            box = bytes(self.buffer[:size])
            del self.buffer[:size]
            if kind == b"ftyp":
                self.init = box
            elif kind == b"moov":
                self.emit(b"I", self.init + box)
                self.init = b""
            elif kind == b"moof":
                self.fragment = box
            elif kind == b"mdat" and self.fragment:
                self.emit(b"M", self.fragment + box)
                self.fragment = b""
        return len(data)


class Media:
    def __init__(self, fps, sample_rate, emit, audio=True):
        self.rate = Fraction(fps / 2).limit_denominator(1001)
        self.time_base = 1 / self.rate
        self.container = av.open(
            FragmentSink(emit), "w", format="mp4", buffer_size=4096,
            options={"movflags": "empty_moov+default_base_moof+frag_keyframe",
                     "flush_packets": "1", "max_interleave_delta": "35000"},
        )
        # Frequent keyframes need bitrate headroom to keep detailed pixel art stable.
        self.video = self.container.add_stream("libx264", rate=self.rate, options={
            "profile": "baseline", "preset": "ultrafast", "tune": "zerolatency", "crf": "16",
            "x264-params": f"keyint={KEYFRAME_INTERVAL}:min-keyint={KEYFRAME_INTERVAL}:"
                           "scenecut=0:bframes=0:threads=2:vbv-maxrate=4800:vbv-bufsize=2400",
        })
        self.video.width = 480
        self.video.height = 320
        self.video.pix_fmt = "yuv420p"
        self.video.codec_context.time_base = self.time_base
        self.video.codec_context.gop_size = KEYFRAME_INTERVAL
        self.video.codec_context.max_b_frames = 0
        self.audio_stream = None
        if audio:
            self.audio_stream = self.container.add_stream("aac", rate=48000)
            self.audio_stream.layout = "stereo"
            self.audio_stream.bit_rate = 96000
            self.resampler = av.AudioResampler(format="fltp", layout="stereo", rate=48000)
        self.source_audio_rate = sample_rate
        self.frame_count = 0
        self.pcm_count = 0

    def _encode(self, stream, frame):
        for packet in stream.encode(frame):
            self.container.mux(packet)

    def push(self, screen, pcm):
        if screen and self.frame_count % 2 == 0:
            data, pitch, pixel_format, bytes_per_pixel = screen
            native = av.VideoFrame(240, 160, pixel_format)
            plane = native.planes[0]
            if pitch == plane.line_size:
                plane.update(data)
            else:
                line_bytes = 240 * bytes_per_pixel
                rows = bytearray(plane.buffer_size)
                for y in range(160):
                    dest = y * plane.line_size
                    rows[dest:dest + line_bytes] = data[y * pitch:y * pitch + line_bytes]
                plane.update(rows)
            frame = native.reformat(480, 320, "yuv420p", interpolation="POINT")
            frame.pts = self.frame_count // 2
            frame.time_base = self.time_base
            self._encode(self.video, frame)
        if self.audio_stream and pcm:
            samples = len(pcm) // 4
            audio = av.AudioFrame(format="s16", layout="stereo", samples=samples)
            audio.planes[0].update(pcm)
            audio.sample_rate = self.source_audio_rate
            audio.pts = self.pcm_count
            audio.time_base = Fraction(1, self.source_audio_rate)
            self.pcm_count += samples
            for frame in self.resampler.resample(audio):
                self._encode(self.audio_stream, frame)
        self.frame_count += 1

    def close(self):
        try:
            if self.audio_stream:
                for frame in self.resampler.resample(None):
                    self._encode(self.audio_stream, frame)
                self._encode(self.audio_stream, None)
            self._encode(self.video, None)
        finally:
            self.container.close()
