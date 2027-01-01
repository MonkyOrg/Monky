Pod::Spec.new do |s|
  s.name           = 'MonkyNet'
  s.version        = '1.0.0'
  s.summary        = 'Pages read for link previews in the Monky app'
  s.description    = 'Name lookup and one-hop page reads, so a link in the chat never reaches the local network'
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
