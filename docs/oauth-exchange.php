<?php
/**
 * Server-side OAuth code/refresh exchange for the Android Desktop Google client.
 * Secret lives only in ../.rewavier-oauth-secret.php (never in the app bundle).
 *
 * Deploy: copy to the site ReWavier/ folder; keep rate-limit cache writable under sys temp.
 */
header('Content-Type: application/json; charset=utf-8');

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
  http_response_code(405);
  echo json_encode(['error' => 'method']);
  exit;
}

/**
 * Simple per-IP sliding window (file cache). Returns false when over limit.
 */
function rewavier_oauth_rate_ok(string $ip, int $maxPerMinute = 45): bool
{
  $dir = rtrim(sys_get_temp_dir(), DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'rewavier-oauth-rate';
  if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
    return true;
  }
  $bucket = (int) floor(time() / 60);
  $file = $dir . DIRECTORY_SEPARATOR . hash('sha256', $ip . '|' . $bucket);
  $count = 0;
  if (is_readable($file)) {
    $count = (int) trim((string) file_get_contents($file));
  }
  $count += 1;
  @file_put_contents($file, (string) $count, LOCK_EX);
  return $count <= $maxPerMinute;
}

$clientIp = (string) ($_SERVER['REMOTE_ADDR'] ?? 'unknown');
if (!rewavier_oauth_rate_ok($clientIp)) {
  http_response_code(429);
  echo json_encode(['error' => 'rate']);
  exit;
}

$secretFile = dirname(__DIR__) . '/.rewavier-oauth-secret.php';
if (!is_readable($secretFile)) {
  http_response_code(503);
  echo json_encode(['error' => 'server']);
  exit;
}

$secret = require $secretFile;
if (!is_string($secret) || $secret === '') {
  http_response_code(503);
  echo json_encode(['error' => 'server']);
  exit;
}

$desktop = '1049963169218-k8i1dmlbsn1nqrv393u8pp111v7v2efc.apps.googleusercontent.com';
$redirect = 'com.googleusercontent.apps.1049963169218-k8i1dmlbsn1nqrv393u8pp111v7v2efc:/oauthredirect';

$clientId = (string) ($_POST['client_id'] ?? '');
$grant = (string) ($_POST['grant_type'] ?? 'authorization_code');

if ($clientId !== $desktop) {
  http_response_code(400);
  echo json_encode(['error' => 'client']);
  exit;
}

$body = [
  'client_id' => $desktop,
  'client_secret' => $secret,
  'grant_type' => $grant,
];

if ($grant === 'authorization_code') {
  $code = (string) ($_POST['code'] ?? '');
  $redirectUri = (string) ($_POST['redirect_uri'] ?? '');
  $verifier = (string) ($_POST['code_verifier'] ?? '');
  if ($code === '' || $redirectUri !== $redirect || $verifier === '' || strlen($code) > 2048) {
    http_response_code(400);
    echo json_encode(['error' => 'request']);
    exit;
  }
  $body['code'] = $code;
  $body['redirect_uri'] = $redirectUri;
  $body['code_verifier'] = $verifier;
} elseif ($grant === 'refresh_token') {
  $refresh = (string) ($_POST['refresh_token'] ?? '');
  if ($refresh === '' || strlen($refresh) > 4096) {
    http_response_code(400);
    echo json_encode(['error' => 'request']);
    exit;
  }
  $body['refresh_token'] = $refresh;
} else {
  http_response_code(400);
  echo json_encode(['error' => 'grant']);
  exit;
}

$ch = curl_init('https://oauth2.googleapis.com/token');
curl_setopt_array($ch, [
  CURLOPT_POST => true,
  CURLOPT_POSTFIELDS => http_build_query($body),
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_TIMEOUT => 20,
]);
$raw = curl_exec($ch);
$status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
curl_close($ch);

if ($raw === false) {
  http_response_code(502);
  echo json_encode(['error' => 'google']);
  exit;
}

http_response_code($status >= 100 ? $status : 502);
echo $raw;