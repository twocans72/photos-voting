/** @type {import('next').NextConfig} */
const nextConfig = {
  // Die App liefert Bilder nur über /api/proxy aus. Der Bildoptimierer von Next
  // (/_next/image) bleibt zu: Offen liesse er sich von aussen auf beliebige
  // Adressen ansetzen, auch auf Dienste im internen Netz.
  images: { unoptimized: true },
  output: 'standalone',
}

module.exports = nextConfig
