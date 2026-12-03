/* Data awal bersih E-Ujian MIN 3 Mukomuko */
window.EXAM_DATA = (function () {
  'use strict';

  const students = [];
  const teachers = [];
  const schedules = [];
  const questions = [];

  const exam = {
    mapel: '',
    kelas: '',
    tingkat: '',
    durasi: 60,
    soal: []
  };

  const results = [];
  const announcements = [];

  const accounts = [
    { role: 'admin', name: 'Operator Madrasah', username: 'admin', password: '123456', detail: 'Administrator Sistem' },
    { role: 'guru', name: 'Guru MIN 3 Mukomuko', username: 'guru', password: '123456', detail: 'Guru Mata Pelajaran' },
    { role: 'kepala', name: 'Kepala Madrasah', username: 'kepala', password: '123456', detail: 'Kepala Madrasah' }
  ];

  const defaultSettings = {
    namaMadrasah: 'MIN 3 Mukomuko',
    npsn: '60705299',
    kepala: 'Kepala Madrasah MIN 3 Mukomuko',
    tahunPelajaran: '2026/2027',
    semester: 'Ganjil',
    kkm: 70,
    durasi: 60,
    acakSoal: false,
    hasilLangsung: true,
    alamat: 'Jl. Lintas Sumatera, Desa Tunggang, Kec. Pondok Suguh, Mukomuko, Bengkulu',
    logo: ''
  };

  return {
    students: students,
    teachers: teachers,
    schedules: schedules,
    questions: questions,
    exam: exam,
    results: results,
    announcements: announcements,
    accounts: accounts,
    defaultSettings: defaultSettings
  };
})();
