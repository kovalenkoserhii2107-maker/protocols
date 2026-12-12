// Публічна конфігурація Firebase (ці значення не є секретом; захист даних — у firestore.rules).
// Заповніть після створення проєкту Firebase: Project settings → Your apps → Web app.
// Поки apiKey порожній, інтерфейс працює в демо-режимі на вигаданих даних.
export const firebaseConfig = {
  apiKey: "",
  authDomain: "",
  projectId: "",
  appId: "",
};
export const FIREBASE_SDK = "https://www.gstatic.com/firebasejs/13.5.0";
// Серверна частина (Vercel). Порожньо — кнопка підключення Диска неактивна.
export const backend = { url: "", googleClientId: "", googleProjectNumber: "" };
