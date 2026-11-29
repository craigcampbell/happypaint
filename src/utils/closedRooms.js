// Rooms that no longer open (server.js CLOSED_ROOM_CODES): the October 2026 ink room
// closed with its event on 2026-11-29. Its address moves to /rooms (the server answers
// a direct load with a 301), and it is left off this device's recent-rooms list.
const CLOSED_ROOM_CODES = new Set(["INKTOBER"]);

export function isClosedRoom(code) {
  return CLOSED_ROOM_CODES.has(String(code || "").toUpperCase());
}
