"use client";
import DeviceScans from "../../device-scans";
export default function Page() {
  return (
    <main>
      <h1>Agent fleet</h1>
      <p>Laptop and endpoint scans reported by enrolled agents.</p>
      <DeviceScans />
    </main>
  );
}
