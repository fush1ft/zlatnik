<?php
// api.php - Multi-Resort Status Checker (PHP 5.2 Compatible)

if (function_exists('date_default_timezone_set')) {
    date_default_timezone_set('Europe/Prague');
}

header('Content-Type: application/json');
header('Access-Control-Allow-Origin: *');

// Configuration
$cacheFile = dirname(__FILE__) . '/status.json';
$cacheTime = 900; // 15 minutes
$envFile = dirname(__FILE__) . '/.env';

// Resort configurations
$resorts = array(
    array(
        'id' => 'zlatnik',
        'name' => 'Ski Zlatník',
        'url' => 'http://www.skizlatnik.cz/',
        'link' => 'http://www.skizlatnik.cz/'
    ),
    array(
        'id' => 'bila',
        'name' => 'Ski Bílá',
        'url' => 'https://www.skibila.cz/zima/aktualni-stav/',
        'link' => 'https://www.skibila.cz/'
    ),
   
);

// Load API key
$config = array();
if (file_exists($envFile)) {
    $lines = file($envFile, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
    if ($lines) {
        foreach ($lines as $line) {
            $line = trim($line);
            if (empty($line) || strpos($line, '#') === 0) continue;
            $parts = explode('=', $line, 2);
            if (count($parts) === 2) {
                $config[trim($parts[0])] = trim($parts[1]);
            }
        }
    }
}
$apiKey = isset($config['GEMINI_API_KEY']) ? $config['GEMINI_API_KEY'] : '';

// Check Cache
if (file_exists($cacheFile) && (time() - filemtime($cacheFile) < $cacheTime)) {
    echo file_get_contents($cacheFile);
    exit;
}

if (!$apiKey) {
    echo json_encode(array('error' => 'API Key missing.'));
    exit;
}

// Process each resort
$results = array();

foreach ($resorts as $resort) {
    // Scrape website
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $resort['url']);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_FOLLOWLOCATION, true);
    curl_setopt($ch, CURLOPT_USERAGENT, 'Mozilla/5.0 (compatible; SkiStatus/1.0)');
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
    curl_setopt($ch, CURLOPT_TIMEOUT, 10);
    $html = curl_exec($ch);
    curl_close($ch);

    if (!$html) {
        $results[] = array(
            'id' => $resort['id'],
            'name' => $resort['name'],
            'link' => $resort['link'],
            'status' => 'unknown',
            'message' => 'Nelze načíst web.',
            'reason' => 'Scraping failed'
        );
        continue;
    }

    // Extract text
    $text = preg_replace('/<script\b[^>]*>(.*?)<\/script>/is', "", $html);
    $text = preg_replace('/<style\b[^>]*>(.*?)<\/style>/is', "", $text);
    $text = strip_tags($text);
    $text = preg_replace('/\s+/', ' ', $text);
    $text = substr($text, 0, 8000);

    // Call Gemini
    $apiUrl = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent?key=" . $apiKey;
    
    $promptText = "Analyze this ski resort text. Is it OPEN or CLOSED? Extract opening hours if mentioned. Look for: provoz, otevreno, uzavreno, Provozujeme, hodiny, cas. Reply JSON: {status: open/closed, message: Czech summary, reason: why, hours: opening hours or null}. Text: " . $text;
    $promptText = str_replace(array("\\", '"', "\n", "\r", "\t"), array("\\\\", '\\"', "\\n", "\\r", "\\t"), $promptText);
    $jsonBody = '{"contents":[{"parts":[{"text":"' . $promptText . '"}]}],"generationConfig":{"response_mime_type":"application/json"}}';

    $ch = curl_init($apiUrl);
    curl_setopt($ch, CURLOPT_POST, true);
    curl_setopt($ch, CURLOPT_POSTFIELDS, $jsonBody);
    curl_setopt($ch, CURLOPT_HTTPHEADER, array('Content-Type: application/json'));
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
    curl_setopt($ch, CURLOPT_SSL_VERIFYHOST, 0);
    curl_setopt($ch, CURLOPT_TIMEOUT, 30);
    $response = curl_exec($ch);
    curl_close($ch);

    $data = json_decode($response, true);
    
    if (isset($data['candidates'][0]['content']['parts'][0]['text'])) {
        $aiResult = json_decode($data['candidates'][0]['content']['parts'][0]['text'], true);
        $results[] = array(
            'id' => $resort['id'],
            'name' => $resort['name'],
            'link' => $resort['link'],
            'status' => isset($aiResult['status']) ? $aiResult['status'] : 'unknown',
            'message' => isset($aiResult['message']) ? $aiResult['message'] : '',
            'reason' => isset($aiResult['reason']) ? $aiResult['reason'] : '',
            'hours' => isset($aiResult['hours']) ? $aiResult['hours'] : null
        );
    } else {
        $results[] = array(
            'id' => $resort['id'],
            'name' => $resort['name'],
            'link' => $resort['link'],
            'status' => 'unknown',
            'message' => 'AI analýza selhala.',
            'reason' => 'API error: ' . (isset($data['error']['message']) ? $data['error']['message'] : 'Unknown error'),
            'debug_response' => substr($response, 0, 500)
        );
    }
}

// Build final response
$output = array(
    'resorts' => $results,
    'timestamp' => date('Y-m-d H:i:s')
);

$jsonOutput = json_encode($output);
file_put_contents($cacheFile, $jsonOutput);
echo $jsonOutput;
?>
