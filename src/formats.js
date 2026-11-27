// Shared format definitions (used by main process and renderer)
(function (root) {
  const EXT = {
    video: ['mp4', 'mov', 'mkv', 'avi', 'wmv', 'flv', 'webm', 'm4v', 'mts', 'm2ts', 'ts', '3gp', 'mpg', 'mpeg', 'vob', 'mxf', 'f4v', 'ogv', 'rmvb', 'divx', 'asf'],
    audio: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma', 'aiff', 'aif', 'amr', 'ac3', 'mka', 'ape'],
    image: ['jpg', 'jpeg', 'png', 'bmp', 'webp', 'tif', 'tiff']
  };

  const GROUPS = [
    { key: 'video', label: 'วิดีโอ', icon: '🎬' },
    { key: 'audio', label: 'เสียง', icon: '🎵' },
    { key: 'image', label: 'รูปภาพ', icon: '🖼️' },
    { key: 'tools', label: 'เครื่องมือ', icon: '🧰' }
  ];

  // kind: video | gif | audio | image | joinVideo | joinAudio
  // accept: which input file types the format accepts
  const FORMATS = {
    mp4: { group: 'video', kind: 'video', label: 'MP4', desc: 'เล่นได้ทุกอุปกรณ์ แนะนำ', color: '#4f46e5', ext: 'mp4', vcodecs: ['h264', 'hevc'], hw: true, accept: ['video'] },
    mkv: { group: 'video', kind: 'video', label: 'MKV', desc: 'Matroska คุณภาพสูง', color: '#0284c7', ext: 'mkv', vcodecs: ['h264', 'hevc'], hw: true, accept: ['video'] },
    mov: { group: 'video', kind: 'video', label: 'MOV', desc: 'QuickTime สำหรับ Apple', color: '#475569', ext: 'mov', vcodecs: ['h264', 'hevc'], hw: true, accept: ['video'] },
    webm: { group: 'video', kind: 'video', label: 'WebM', desc: 'สำหรับเว็บไซต์ (VP9)', color: '#16a34a', ext: 'webm', vcodecs: ['vp9'], accept: ['video'] },
    avi: { group: 'video', kind: 'video', label: 'AVI', desc: 'เครื่องเล่น DVD รุ่นเก่า', color: '#d97706', ext: 'avi', vcodecs: ['mpeg4'], accept: ['video'] },
    wmv: { group: 'video', kind: 'video', label: 'WMV', desc: 'Windows Media', color: '#2563eb', ext: 'wmv', vcodecs: ['wmv2'], accept: ['video'] },
    gif: { group: 'video', kind: 'gif', label: 'GIF', desc: 'ภาพเคลื่อนไหว', color: '#db2777', ext: 'gif', accept: ['video'] },

    mp3: { group: 'audio', kind: 'audio', label: 'MP3', desc: 'ไฟล์เสียงยอดนิยม', color: '#7c3aed', ext: 'mp3', acodec: 'libmp3lame', bitrate: true, accept: ['audio', 'video'] },
    m4a: { group: 'audio', kind: 'audio', label: 'M4A', desc: 'AAC คุณภาพดี', color: '#9333ea', ext: 'm4a', acodec: 'aac', bitrate: true, accept: ['audio', 'video'] },
    wav: { group: 'audio', kind: 'audio', label: 'WAV', desc: 'ไม่บีบอัด', color: '#0891b2', ext: 'wav', acodec: 'pcm_s16le', accept: ['audio', 'video'] },
    flac: { group: 'audio', kind: 'audio', label: 'FLAC', desc: 'บีบอัดแบบไม่เสียคุณภาพ', color: '#0d9488', ext: 'flac', acodec: 'flac', accept: ['audio', 'video'] },
    ogg: { group: 'audio', kind: 'audio', label: 'OGG', desc: 'Vorbis', color: '#ea580c', ext: 'ogg', acodec: 'libvorbis', bitrate: true, accept: ['audio', 'video'] },

    jpg: { group: 'image', kind: 'image', label: 'JPG', desc: 'รูปภาพทั่วไป', color: '#e11d48', ext: 'jpg', accept: ['image'] },
    png: { group: 'image', kind: 'image', label: 'PNG', desc: 'ไม่เสียคุณภาพ', color: '#059669', ext: 'png', accept: ['image'] },
    webp: { group: 'image', kind: 'image', label: 'WebP', desc: 'ไฟล์เล็กสำหรับเว็บ', color: '#65a30d', ext: 'webp', accept: ['image'] },

    joinVideo: { group: 'tools', kind: 'joinVideo', label: 'รวมวิดีโอ', short: 'JOIN', desc: 'ต่อวิดีโอหลายไฟล์เป็นไฟล์เดียว', color: '#be123c', ext: 'mp4', accept: ['video'] },
    joinAudio: { group: 'tools', kind: 'joinAudio', label: 'รวมเสียง', short: 'JOIN', desc: 'ต่อไฟล์เสียงหลายไฟล์เป็นไฟล์เดียว', color: '#6d28d9', ext: 'mp3', accept: ['audio', 'video'] }
  };

  const CODEC_LABEL = { h264: 'H.264', hevc: 'H.265/HEVC', vp9: 'VP9', mpeg4: 'MPEG-4 (Xvid)', wmv2: 'WMV8' };

  const DEFAULTS = {
    video: { resolutions: [1080, 720], vcodec: null, quality: 'medium', speed: 'balanced', fps: 'source', abitrate: 160, mute: false, hw: true, skipUpscale: true },
    gif: { width: 480, fps: 15 },
    audio: { abitrate: 192, samplerate: 'source', channels: 'source', normalize: false },
    image: { size: 0, quality: 'high' },
    joinVideo: { resolution: 1080, vcodec: 'h264', quality: 'medium', speed: 'balanced', fps: 30, abitrate: 160, hw: true },
    joinAudio: { outFormat: 'mp3', abitrate: 192 }
  };

  const api = { EXT, GROUPS, FORMATS, CODEC_LABEL, DEFAULTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.VR_FORMATS = api;
})(this);
