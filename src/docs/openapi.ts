export const openApiDocument = {
  openapi: '3.1.0',
  info: {
    title: 'dicarikan API',
    version: '1.0.0',
    description:
      'REST API untuk platform lead generation B2B dan analisis pasar lokal berbasis data Google Maps (Indonesia +62).'
  },
  servers: [
    {
      url: 'http://localhost:5000',
      description: 'Local Development Server'
    }
  ],
  tags: [
    { name: 'Health', description: 'Status kesehatan layanan' },
    { name: 'Auth', description: 'Autentikasi sesi berbasis httpOnly JWT cookie' },
    { name: 'Searches', description: 'Pembuatan dan riwayat sesi pencarian multi-keyword' },
    { name: 'Batches', description: 'Status scraping, data bisnis, peta, analitik whitespace, dan ekspor CSV' },
    { name: 'Leads & CRM', description: 'Manajemen status outreach WhatsApp, catatan, dan riwayat aktivitas' },
    { name: 'Templates', description: 'Pengelolaan template pesan WhatsApp pengguna' }
  ],
  components: {
    securitySchemes: {
      cookieAuth: {
        type: 'apiKey',
        in: 'cookie',
        name: 'dicarikan_token'
      }
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        properties: {
          error: {
            type: 'object',
            properties: {
              code: { type: 'string', example: 'VALIDATION_ERROR' },
              message: { type: 'string', example: 'Input tidak valid' }
            },
            required: ['code', 'message']
          }
        }
      },
      RegisterRequest: {
        type: 'object',
        required: ['name', 'email', 'password'],
        properties: {
          name: { type: 'string', example: 'Budi Santoso' },
          email: { type: 'string', format: 'email', example: 'budi@agensi.id' },
          password: { type: 'string', minLength: 8, example: 'Rahasia123!' }
        }
      },
      LoginRequest: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string', format: 'email', example: 'budi@agensi.id' },
          password: { type: 'string', example: 'Rahasia123!' }
        }
      },
      CreateSearchRequest: {
        type: 'object',
        required: ['keywords', 'location'],
        properties: {
          keywords: {
            type: 'array',
            items: { type: 'string' },
            example: ['kedai kopi', 'barbershop']
          },
          location: { type: 'string', example: 'Sleman' },
          include_details: {
            type: 'boolean',
            default: true,
            description: 'Jika false, lewati scraping detail telepon dan website agar jauh lebih cepat'
          }
        }
      },
      PatchLeadRequest: {
        type: 'object',
        properties: {
          contact_status: {
            type: 'string',
            enum: [
              'Belum_Dihubungi',
              'Pesan_Perkenalan_Terkirim',
              'Reminder_1_Terkirim',
              'Reminder_2_Terkirim'
            ]
          },
          reaction_label: {
            type: 'string',
            enum: ['Belum_Dijawab', 'Positif', 'Netral', 'Negatif']
          },
          notes: { type: 'string', nullable: true, maxLength: 1000 },
          do_not_contact: { type: 'boolean' },
          follow_up_at: { type: 'string', format: 'date-time', nullable: true }
        }
      },
      PutTemplateRequest: {
        type: 'object',
        required: ['body'],
        properties: {
          body: {
            type: 'string',
            example: 'Halo {nama_usaha}, saya {nama_pengguna} dari {wilayah}.'
          }
        }
      }
    }
  },
  paths: {
    '/api/health': {
      get: {
        tags: ['Health'],
        summary: 'Cek kesehatan server API',
        responses: {
          '200': { description: 'Server aktif' }
        }
      }
    },
    '/api/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Registrasi akun pengguna baru',
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/RegisterRequest' } }
          }
        },
        responses: {
          '201': { description: 'Registrasi berhasil dan cookie sesi diset' },
          '400': { description: 'Validasi gagal' },
          '409': { description: 'Email sudah terdaftar' }
        }
      }
    },
    '/api/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Login pengguna (maks. 5 gagal per 15 menit per IP + email)',
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/LoginRequest' } }
          }
        },
        responses: {
          '200': { description: 'Login berhasil' },
          '401': { description: 'Kredensial salah' },
          '429': { description: 'Rate limit login tercapai' }
        }
      }
    },
    '/api/auth/logout': {
      post: {
        tags: ['Auth'],
        summary: 'Logout dan hapus cookie sesi',
        responses: { '200': { description: 'Logout berhasil' } }
      }
    },
    '/api/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'Ambil profil pengguna aktif',
        security: [{ cookieAuth: [] }],
        responses: {
          '200': { description: 'Profil pengguna' },
          '401': { description: 'Belum login' }
        }
      },
      patch: {
        tags: ['Auth'],
        summary: 'Perbarui nama profil pengguna aktif',
        security: [{ cookieAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name'],
                properties: { name: { type: 'string', minLength: 2, maxLength: 100 } }
              }
            }
          }
        },
        responses: {
          '200': { description: 'Profil diperbarui' },
          '400': { description: 'Validasi gagal' }
        }
      }
    },
    '/api/searches': {
      post: {
        tags: ['Searches'],
        summary: 'Buat sesi pencarian baru dan masukkan batch ke antrean',
        security: [{ cookieAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/CreateSearchRequest' } }
          }
        },
        responses: {
          '201': { description: 'Session dan batch berhasil dibuat' },
          '400': { description: 'Validasi gagal' }
        }
      },
      get: {
        tags: ['Searches'],
        summary: 'Daftar riwayat sesi dan batch pencarian milik pengguna',
        security: [{ cookieAuth: [] }],
        responses: { '200': { description: 'Daftar sesi pencarian' } }
      },
      delete: {
        tags: ['Searches'],
        summary: 'Hapus seluruh riwayat sesi dan batch pencarian milik pengguna',
        security: [{ cookieAuth: [] }],
        responses: { '200': { description: 'Seluruh riwayat dihapus' } }
      }
    },
    '/api/searches/{sessionId}': {
      delete: {
        tags: ['Searches'],
        summary: 'Hapus satu sesi pencarian beserta seluruh batch-nya',
        security: [{ cookieAuth: [] }],
        parameters: [{ name: 'sessionId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Sesi dihapus' } }
      }
    },
    '/api/sessions/{sessionId}': {
      get: {
        tags: ['Searches'],
        summary: 'Ringkasan sesi pencarian dan daftar batch',
        security: [{ cookieAuth: [] }],
        parameters: [{ name: 'sessionId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Detail sesi' },
          '403': { description: 'Bukan pemilik' },
          '404': { description: 'Tidak ditemukan' }
        }
      }
    },
    '/api/batches/{batchId}/status': {
      get: {
        tags: ['Batches'],
        summary: 'Polling status dan progres scraping batch',
        security: [{ cookieAuth: [] }],
        parameters: [{ name: 'batchId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Status progres batch' } }
      }
    },
    '/api/batches/{batchId}/resume': {
      post: {
        tags: ['Batches'],
        summary: 'Lanjutkan sub-tugas scraping yang belum selesai atau gagal',
        security: [{ cookieAuth: [] }],
        parameters: [{ name: 'batchId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Batch dimasukkan kembali ke antrean' } }
      }
    },
    '/api/batches/{batchId}/cancel': {
      post: {
        tags: ['Batches'],
        summary: 'Batalkan batch tanpa menghapus data yang sudah tersimpan',
        security: [{ cookieAuth: [] }],
        parameters: [{ name: 'batchId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Batch dibatalkan' } }
      }
    },
    '/api/batches/{batchId}': {
      delete: {
        tags: ['Batches'],
        summary: 'Hapus batch dan tautannya (data master Businesses dan Leads tetap aman)',
        security: [{ cookieAuth: [] }],
        parameters: [{ name: 'batchId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Batch dihapus' } }
      }
    },
    '/api/batches/{batchId}/businesses': {
      get: {
        tags: ['Batches'],
        summary: 'Daftar bisnis terpaginasi, terurut, dan terfilter dalam batch',
        security: [{ cookieAuth: [] }],
        parameters: [
          { name: 'batchId', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'q', in: 'query', schema: { type: 'string' } },
          { name: 'city', in: 'query', schema: { type: 'string' } },
          { name: 'district', in: 'query', schema: { type: 'string' } },
          {
            name: 'scale',
            in: 'query',
            schema: { type: 'string', enum: ['UMKM Tunggal', 'Jaringan / Multi-Cabang'] }
          },
          { name: 'min_reviews', in: 'query', schema: { type: 'integer' } },
          { name: 'has_phone', in: 'query', schema: { type: 'boolean' } },
          { name: 'needs_follow_up', in: 'query', schema: { type: 'boolean' } },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 50, maximum: 200 } }
        ],
        responses: { '200': { description: 'Daftar bisnis dalam batch' } }
      }
    },
    '/api/batches/{batchId}/map': {
      get: {
        tags: ['Batches'],
        summary: 'Titik koordinat ringkas untuk Deck.gl sesuai filter aktif',
        security: [{ cookieAuth: [] }],
        parameters: [{ name: 'batchId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Daftar titik koordinat peta' } }
      }
    },
    '/api/batches/{batchId}/analytics': {
      get: {
        tags: ['Batches'],
        summary: 'Indeks Whitespace per kecamatan, skala usaha, dan metrik kelengkapan',
        security: [{ cookieAuth: [] }],
        parameters: [{ name: 'batchId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Data analitik batch' } }
      }
    },
    '/api/batches/{batchId}/export.csv': {
      get: {
        tags: ['Batches'],
        summary: 'Ekspor CSV UTF-8 dengan BOM sesuai filter aktif',
        security: [{ cookieAuth: [] }],
        parameters: [{ name: 'batchId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': {
            description: 'File CSV',
            content: { 'text/csv': { schema: { type: 'string' } } }
          }
        }
      }
    },
    '/api/leads/{leadId}': {
      get: {
        tags: ['Leads & CRM'],
        summary: 'Detail bisnis, status CRM, riwayat aktivitas, dan daftar batch terkait',
        security: [{ cookieAuth: [] }],
        parameters: [{ name: 'leadId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Detail lead' } }
      },
      patch: {
        tags: ['Leads & CRM'],
        summary: 'Perbarui status kontak, label reaksi, catatan, DNC, atau tanggal follow-up',
        security: [{ cookieAuth: [] }],
        parameters: [{ name: 'leadId', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/PatchLeadRequest' } }
          }
        },
        responses: { '200': { description: 'Lead diperbarui dan event tercatat' } }
      }
    },
    '/api/templates': {
      get: {
        tags: ['Templates'],
        summary: 'Ambil 3 template WhatsApp pengguna dan teks bawaan',
        security: [{ cookieAuth: [] }],
        responses: { '200': { description: 'Daftar template WhatsApp' } }
      }
    },
    '/api/templates/{kind}': {
      put: {
        tags: ['Templates'],
        summary: 'Ubah isi template WhatsApp pengguna',
        security: [{ cookieAuth: [] }],
        parameters: [
          {
            name: 'kind',
            in: 'path',
            required: true,
            schema: { type: 'string', enum: ['intro', 'reminder_1', 'reminder_2'] }
          }
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/PutTemplateRequest' } }
          }
        },
        responses: { '200': { description: 'Template berhasil disimpan' } }
      }
    }
  }
} as const;
