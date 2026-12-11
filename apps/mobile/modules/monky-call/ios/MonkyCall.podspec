Pod::Spec.new do |s|
  s.name           = 'MonkyCall'
  s.version        = '1.0.0'
  s.summary        = 'Call audio for the Monky app'
  s.description    = 'Audio session and routing of a Monky call'
  s.license        = 'GPL-3.0-or-later'
  s.author         = 'Monky'
  s.homepage       = 'https://github.com/MonkyOrg/Monky'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/MonkyOrg/Monky.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end