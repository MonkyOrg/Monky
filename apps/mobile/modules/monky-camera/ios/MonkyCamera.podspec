Pod::Spec.new do |s|
  s.name           = 'MonkyCamera'
  s.version        = '1.0.0'
  s.summary        = 'Camera background effects for the Monky app'
  s.description    = 'Blurs or replaces the background of the camera on the phone itself'
  s.license        = 'GPL-3.0-or-later'
  s.author         = 'Monky'
  s.homepage       = 'https://github.com/MonkyOrg/Monky'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/MonkyOrg/Monky.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  # The camera's frames pass through this module before they are sent.
  s.dependency 'react-native-webrtc'
  s.dependency 'JitsiWebRTC'

  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
