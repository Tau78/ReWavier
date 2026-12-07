Pod::Spec.new do |s|
  s.name           = 'MediaRemote'
  s.version        = '1.0.0'
  s.summary        = 'Lock screen / Bluetooth media commands for ReWavier'
  s.description    = 'Wires play, pause, stop, next, previous to JS for Control Center and car Bluetooth.'
  s.author         = 'ReWavier'
  s.homepage       = 'https://github.com/Tau78/ReWavier'
  s.license        = 'MIT'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'MediaPlayer'
  s.source_files = '*.swift'
end
