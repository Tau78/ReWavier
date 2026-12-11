const appJson = require('./app.json');

function isGoogleClientId(value) {
  return typeof value === 'string' && /^\d+-[a-zA-Z0-9]+\.apps\.googleusercontent\.com$/.test(value);
}

function reversedGoogleScheme(clientId) {
  if (!isGoogleClientId(clientId)) {
    return null;
  }
  return `com.googleusercontent.apps.${clientId.replace(/\.apps\.googleusercontent\.com$/i, '')}`;
}

const DESKTOP_GOOGLE_CLIENT_ID =
  '1049963169218-k8i1dmlbsn1nqrv393u8pp111v7v2efc.apps.googleusercontent.com';

const iosClientId = isGoogleClientId(
  process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID || appJson.expo.extra?.googleIosClientId || '',
)
  ? process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID || appJson.expo.extra?.googleIosClientId
  : '';
const expoIosClientId = isGoogleClientId(
  process.env.EXPO_PUBLIC_GOOGLE_EXPO_IOS_CLIENT_ID ||
    appJson.expo.extra?.googleExpoIosClientId ||
    '',
)
  ? process.env.EXPO_PUBLIC_GOOGLE_EXPO_IOS_CLIENT_ID || appJson.expo.extra?.googleExpoIosClientId
  : '';
const webClientId = isGoogleClientId(
  process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID || appJson.expo.extra?.googleWebClientId || '',
)
  ? process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID || appJson.expo.extra?.googleWebClientId
  : '';
const androidClientId = isGoogleClientId(
  process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID ||
    appJson.expo.extra?.googleAndroidClientId ||
    '',
)
  ? process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID || appJson.expo.extra?.googleAndroidClientId
  : '';
const desktopClientId = isGoogleClientId(DESKTOP_GOOGLE_CLIENT_ID)
  ? DESKTOP_GOOGLE_CLIENT_ID
  : '';
const storeScheme = reversedGoogleScheme(iosClientId);
const expoScheme = reversedGoogleScheme(expoIosClientId);
const androidNativeScheme = reversedGoogleScheme(androidClientId || desktopClientId);
const urlSchemes = ['rewavier'];
if (storeScheme) {
  urlSchemes.push(storeScheme);
}
if (expoScheme && expoScheme !== storeScheme) {
  urlSchemes.push(expoScheme);
}

module.exports = {
  expo: {
    ...appJson.expo,
    extra: {
      ...appJson.expo.extra,
      googleIosClientId: iosClientId,
      googleExpoIosClientId: expoIosClientId,
      googleAndroidClientId: androidClientId,
      googleWebClientId: webClientId,
      /** OAuth client secrets must never ship in extra (OTA manifest is public). Android Desktop uses oauth-exchange.php. */
      iosBuildNumber: appJson.expo.ios?.buildNumber ?? '',
    },
    ios: {
      ...appJson.expo.ios,
      infoPlist: {
        ...appJson.expo.ios.infoPlist,
        CFBundleURLTypes: [
          {
            CFBundleURLSchemes: urlSchemes,
          },
        ],
      },
    },
    android: {
      ...appJson.expo.android,
      intentFilters: [
        ...(appJson.expo.android?.intentFilters ?? []),
        {
          action: 'VIEW',
          category: ['BROWSABLE', 'DEFAULT'],
          data: [
            { scheme: 'rewavier', host: 'oauth' },
            { scheme: 'rewavier', pathPrefix: '/oauth' },
          ],
        },
        ...(androidNativeScheme
          ? [
              {
                action: 'VIEW',
                category: ['BROWSABLE', 'DEFAULT'],
                data: [{ scheme: androidNativeScheme }],
              },
            ]
          : []),
      ],
    },
  },
};
