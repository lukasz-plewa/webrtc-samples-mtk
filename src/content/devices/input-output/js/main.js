/*
*  Copyright (c) 2015 The WebRTC project authors. All Rights Reserved.
*
*  Use of this source code is governed by a BSD-style license
*  that can be found in the LICENSE file in the root of the source
*  tree.
*/

'use strict';

const videoElement = document.querySelector('video');
const audioInputSelect = document.querySelector('select#audioSource');
const audioOutputSelect = document.querySelector('select#audioOutput');
const videoSelect = document.querySelector('select#videoSource');
const noiseSuppressionCheckbox = document.querySelector('input#noiseSuppression');
const echoCancellationCheckbox = document.querySelector('input#echoCancellation');
const autoGainControlCheckbox = document.querySelector('input#autoGainControl');
const selectors = [audioInputSelect, audioOutputSelect, videoSelect];
let hasMic = false;
let hasCamera = false;
let streamStarted = false;
let hasPermission = false;

audioOutputSelect.disabled = !('sinkId' in HTMLMediaElement.prototype);

function getDevices() {
  navigator.mediaDevices.enumerateDevices().then(gotDevices).catch(handleError);
}

function gotDevices(deviceInfos) {
  hasMic = false;
  hasCamera = false;
  hasPermission = false;
  // Handles being called several times to update labels. Preserve values.
  const values = selectors.map(select => select.value);
  selectors.forEach(select => {
    while (select.firstChild) {
      select.removeChild(select.firstChild);
    }
  });
  for (let i = 0; i !== deviceInfos.length; ++i) {
    const deviceInfo = deviceInfos[i];
    if (deviceInfo.deviceId == '') {
      continue;
    }
    // If we get at least one deviceId, that means user has granted user
    // media permissions.
    hasPermission = true;
    const option = document.createElement('option');
    option.value = deviceInfo.deviceId;
    if (deviceInfo.kind === 'audioinput') {
      hasMic = true;
      option.text = deviceInfo.label || `microphone ${audioInputSelect.length + 1}`;
      audioInputSelect.appendChild(option);
    } else if (deviceInfo.kind === 'audiooutput') {
      option.text = deviceInfo.label || `speaker ${audioOutputSelect.length + 1}`;
      audioOutputSelect.appendChild(option);
    } else if (deviceInfo.kind === 'videoinput') {
      hasCamera = true;
      option.text = deviceInfo.label || `camera ${videoSelect.length + 1}`;
      videoSelect.appendChild(option);
    } else {
      console.log('Some other kind of source/device: ', deviceInfo);
    }
  }
  selectors.forEach((select, selectorIndex) => {
    if (Array.prototype.slice.call(select.childNodes).some(n => n.value === values[selectorIndex])) {
      select.value = values[selectorIndex];
    }
  });
  start();
}

// Attach audio output device to video element using device/sink ID.
function attachSinkId(element, sinkId) {
  if (typeof element.sinkId !== 'undefined') {
    element.setSinkId(sinkId)
        .then(() => {
          console.log(`Success, audio output device attached: ${sinkId}`);
        })
        .catch(error => {
          let errorMessage = error;
          if (error.name === 'SecurityError') {
            errorMessage = `You need to use HTTPS for selecting audio output device: ${error}`;
          }
          console.error(errorMessage);
          // Jump back to first output device in the list as it's the default.
          audioOutputSelect.selectedIndex = 0;
        });
  } else {
    console.warn('Browser does not support output device selection.');
  }
}

function changeAudioDestination() {
  const audioDestination = audioOutputSelect.value;
  attachSinkId(videoElement, audioDestination);
}

function handleError(error) {
  console.error('navigator.MediaDevices.getUserMedia error: ', error.name, error.message, error);
}

function start() {
  startInternal(false);
}

function startConstraints() {
  startInternal(true);
}

function startInternal(force) {
  const audioSource = audioInputSelect.value || undefined;
  const videoSource = videoSelect.value || undefined;
  // The mtk-mdp driver on genio-1200 can open the mdp-capture (hdmi-rx) device
  // only ONCE per page load. ANY re-open tears down the live capture and the
  // video track goes to readyState "ended" -- this includes forced re-opens
  // from the device-selector / checkbox onchange handlers, which fire
  // spuriously as the device list churns (mdp-capture disappears from
  // enumerateDevices while open, then reappears). So open exactly once, ever,
  // and ignore `force`. To change the source or audio-processing options on
  // this hardware, reload the page.
  if (streamStarted) {
    return;
  }
  // Close existing streams.
  if (window.stream) {
    window.stream.getTracks().forEach(track => {
      track.stop();
    });
  }
  // Pin an exact 1080p capture mode. The mtk-mdp/hdmi-rx path on genio-1200
  // produces malformed frames at low resolutions and black frames when asked
  // for a resolution range it cannot deliver, so request an exact mode the
  // driver can produce. Change to 1280x720 if your HDMI source is 720p.
  const videoConstraints = {
    width: {exact: 1920},
    height: {exact: 1080}
  };
  if (hasCamera) {
    videoConstraints.deviceId = videoSource ? {exact: videoSource} : undefined;
  }
  const audioConstraints = {
    noiseSuppression: noiseSuppressionCheckbox.checked,
    echoCancellation: echoCancellationCheckbox.checked,
    autoGainControl: autoGainControlCheckbox.checked
  };
  if (hasMic) {
    audioConstraints.deviceId = audioSource ? {exact: audioSource} : undefined;
  }
  // Mark started synchronously so the ondevicechange / label-refresh re-entries
  // return early -- the device is opened exactly once (see the guard comment).
  streamStarted = true;
  // Open VIDEO and AUDIO in SEPARATE getUserMedia() calls. On this platform a
  // combined getUserMedia({audio, video}) fails to deliver media, while the
  // video-only samples (gum, resolution, record) work. So open video by itself
  // first -- exactly like those samples -- show it immediately, then open audio
  // separately and add it to the same stream. Each track is added to one
  // MediaStream that backs the <video> element.
  openStream(videoConstraints, audioConstraints);
}

async function openStream(videoConstraints, audioConstraints) {
  try {
    const videoStream = await navigator.mediaDevices.getUserMedia({video: videoConstraints});
    // Use the getUserMedia() stream DIRECTLY as srcObject, exactly like the
    // working gum sample. Do NOT create a new MediaStream and move the track
    // into it: on this platform discarding the original getUserMedia stream
    // releases the underlying capture (mdp-capture reappears in
    // enumerateDevices and the video goes black).
    window.stream = videoStream; // make stream available to console
    videoElement.srcObject = videoStream;
    const audioStream = await navigator.mediaDevices.getUserMedia({audio: audioConstraints});
    // Keep a reference to the audio stream so it is not garbage-collected
    // (which would release the capture), then add its track to the video
    // stream so both play from the one <video> element.
    window.audioStream = audioStream;
    audioStream.getAudioTracks().forEach(track => videoStream.addTrack(track));
  } catch (error) {
    handleError(error);
  }
  // Do NOT re-enumerate devices here. On the genio-1200, calling
  // enumerateDevices() while mdp-capture is open re-probes the V4L2 node and
  // releases the capture (video goes black; the device reappears in the list).
  // Permission is already persisted, so the dropdowns were populated by the
  // initial getDevices() before opening -- no refresh is needed.
}

// Re-open ONLY the audio track, leaving the mdp-capture video untouched. Video
// cannot be re-opened on this hardware, but audio is a separate device, so the
// audio-source dropdown and the noise-suppression / echo-cancellation /
// auto-gain checkboxes can take effect without disturbing the video. Used
// instead of a full re-open for all audio-related controls.
async function changeAudio() {
  if (!streamStarted || !window.stream) {
    return;
  }
  // Stop and remove the current audio track(s) before opening the new one.
  window.stream.getAudioTracks().forEach(track => {
    track.stop();
    window.stream.removeTrack(track);
  });
  const audioSource = audioInputSelect.value || undefined;
  const audioConstraints = {
    noiseSuppression: noiseSuppressionCheckbox.checked,
    echoCancellation: echoCancellationCheckbox.checked,
    autoGainControl: autoGainControlCheckbox.checked
  };
  if (hasMic) {
    audioConstraints.deviceId = audioSource ? {exact: audioSource} : undefined;
  }
  try {
    const audioStream = await navigator.mediaDevices.getUserMedia({audio: audioConstraints});
    window.audioStream = audioStream;
    audioStream.getAudioTracks().forEach(track => window.stream.addTrack(track));
  } catch (error) {
    handleError(error);
  }
}

// Audio input + processing controls re-open only the audio track (see
// changeAudio). The video source cannot be switched at runtime on this
// hardware (single-open mdp-capture) -- reload the page to change it.
audioInputSelect.onchange = changeAudio;
audioOutputSelect.onchange = changeAudioDestination;
videoSelect.onchange = startConstraints;
noiseSuppressionCheckbox.onchange = changeAudio;
echoCancellationCheckbox.onchange = changeAudio;
autoGainControlCheckbox.onchange = changeAudio;
// Only re-enumerate on device changes BEFORE the capture is open. Once
// mdp-capture is open, enumerateDevices() would re-probe and release it, so
// ignore devicechange after that (see openStream()).
navigator.mediaDevices.ondevicechange = () => {
  if (!streamStarted) {
    getDevices();
  }
};

getDevices();
