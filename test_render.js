const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const logoTransBase64 = fs.readFileSync('frontend/public/logo-transparent.png').toString('base64');

const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
@page { size: 297mm 167mm; margin: 0; }
body { margin: 0; background: #0B1120; font-family: sans-serif; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; gap: 40px; }
.logo-large { display: flex; align-items: center; gap: 20px; }
.icon-box-lg { width: 80px; height: 80px; border-radius: 22px; background: linear-gradient(135deg, #FFD100 0%, #FFB300 100%); display: flex; align-items: center; justify-content: center; padding: 14px; box-shadow: 0 10px 30px rgba(255, 209, 0, 0.5); }
.text-lg { font-size: 56px; font-weight: 900; color: #FFD100; font-family: 'Space Grotesk', sans-serif; letter-spacing: -1px; }

.logo-small { display: flex; align-items: center; gap: 14px; }
.icon-box-sm { width: 42px; height: 42px; border-radius: 12px; background: linear-gradient(135deg, #FFD100 0%, #FFB300 100%); display: flex; align-items: center; justify-content: center; padding: 7px; box-shadow: 0 4px 16px rgba(255, 209, 0, 0.4); }
.text-sm { font-size: 26px; font-weight: 900; color: #FFD100; font-family: 'Space Grotesk', sans-serif; letter-spacing: -0.5px; }
img { width: 100%; height: 100%; object-fit: contain; filter: brightness(0) invert(1); }
</style>
</head>
<body>
  <div class="logo-large">
    <div class="icon-box-lg">
      <img src="data:image/png;base64,${logoTransBase64}" />
    </div>
    <div class="text-lg">Staffivaa</div>
  </div>
  <div class="logo-small">
    <div class="icon-box-sm">
      <img src="data:image/png;base64,${logoTransBase64}" />
    </div>
    <div class="text-sm">Staffivaa</div>
  </div>
</body>
</html>`;

fs.writeFileSync('test_logo_check.html', html, 'utf8');
const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
execFileSync(edgePath, ['--headless=new', '--disable-gpu', '--no-pdf-header-footer', '--print-to-pdf=test_logo_check.pdf', path.resolve('test_logo_check.html')]);
console.log('PDF rendered successfully:', fs.existsSync('test_logo_check.pdf'));
