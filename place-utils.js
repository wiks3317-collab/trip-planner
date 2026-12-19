// 景點地點資料轉換工具：純函式，不依賴 Firebase 或畫面狀態。
export function placeToFields(place) {
  if (!place || typeof place.lat !== 'number' || !Number.isFinite(place.lat) ||
      typeof place.lng !== 'number' || !Number.isFinite(place.lng) ||
      place.lat < -90 || place.lat > 90 || place.lng < -180 || place.lng > 180) {
    return { placeId: null, lat: null, lng: null, placeName: null, placeAddress: null, placeSource: null };
  }
  const source = ['picked', 'auto', 'url'].includes(place.source) ? place.source : 'picked';
  return {
    placeId: typeof place.placeId === 'string' && place.placeId.trim() ? place.placeId.trim() : null,
    lat: place.lat,
    lng: place.lng,
    placeName: typeof place.name === 'string' ? place.name.trim().slice(0, 300) || null : null,
    placeAddress: typeof place.address === 'string' ? place.address.trim().slice(0, 500) || null : null,
    placeSource: source,
  };
}

export function spotToPlace(spot) {
  if (!spot || typeof spot.lat !== 'number' || !Number.isFinite(spot.lat) ||
      typeof spot.lng !== 'number' || !Number.isFinite(spot.lng) ||
      spot.lat < -90 || spot.lat > 90 || spot.lng < -180 || spot.lng > 180) return null;
  return {
    placeId: typeof spot.placeId === 'string' ? spot.placeId : null,
    lat: spot.lat,
    lng: spot.lng,
    name: typeof spot.placeName === 'string' ? spot.placeName : '',
    address: typeof spot.placeAddress === 'string' ? spot.placeAddress : '',
    source: ['picked', 'auto', 'url'].includes(spot.placeSource) ? spot.placeSource : 'picked',
  };
}
