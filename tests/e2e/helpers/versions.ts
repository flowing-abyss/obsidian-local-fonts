// 1.13.0 was an early access build. The first public 1.13 desktop
// installer and Android APK available to CI are both 1.13.4.
export function publicVersions(spec: string): string {
  return spec.replace(/\bearliest\b/g, '1.13.4');
}
