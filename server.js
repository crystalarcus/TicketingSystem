const express = require('express');
const bodyParser = require('body-parser');
const { pool } = require('./db');

const app = express();
app.use(bodyParser.json());

const PORT = process.env.PORT || 3000;

// GET /cinemas
app.get('/cinemas', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT cinema_id, name, location FROM cinema ORDER BY name');
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'DB error' });
  }
});

// GET /cinemas/:cinemaId/screens
app.get('/cinemas/:cinemaId/screens', async (req, res) => {
  const cinemaId = req.params.cinemaId;
  try {
    const [rows] = await pool.query('SELECT screen_id, screen_name, capacity FROM screen WHERE cinema_id = ?', [cinemaId]);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'DB error' });
  }
});

// GET /shows?cinema_id=1&from=2025-01-01
app.get('/shows', async (req, res) => {
  const { cinema_id, from } = req.query;
  try {
    const params = [];
    let sql = `
      SELECT mp.play_id, mp.show_time, mp.base_price, m.movie_id, m.title, s.screen_id, s.screen_name, c.cinema_id, c.name as cinema_name
      FROM movie_play mp
      JOIN movie m ON mp.movie_id = m.movie_id
      JOIN screen s ON mp.screen_id = s.screen_id
      JOIN cinema c ON s.cinema_id = c.cinema_id
    `;
    const clauses = [];
    if (cinema_id) {
      clauses.push('c.cinema_id = ?');
      params.push(cinema_id);
    }
    if (from) {
      clauses.push('mp.show_time >= ?');
      params.push(from);
    }
    if (clauses.length) {
      sql += ' WHERE ' + clauses.join(' AND ');
    }
    sql += ' ORDER BY mp.show_time';

    const [rows] = await pool.query(sql, params);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'DB error' });
  }
});

// GET /shows/:playId/availability
app.get('/shows/:playId/availability', async (req, res) => {
  const playId = req.params.playId;
  try {
    // find screen capacity
    const [[playRow]] = await pool.query(
      `SELECT mp.play_id, mp.show_time, mp.base_price, s.capacity
       FROM movie_play mp
       JOIN screen s ON mp.screen_id = s.screen_id
       WHERE mp.play_id = ?`,
      [playId]
    );
    if (!playRow) return res.status(404).json({ error: 'Play not found' });

    const [[countRow]] = await pool.query(
      'SELECT COUNT(*) AS booked FROM ticket WHERE play_id = ?',
      [playId]
    );

    const capacity = playRow.capacity || 0;
    const booked = countRow.booked || 0;
    const seats_left = Math.max(0, capacity - booked);
    res.json({ play_id: +playId, seats_left, capacity, booked });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'DB error' });
  }
});

// POST /bookings
/*
Request body example:
{
  "customer_id": 42,
  "play_id": 123,
  "seats": ["A1","A2"],
  "payment_method": "CARD"
}
*/
app.post('/bookings', async (req, res) => {
  const { customer_id, play_id, seats, payment_method } = req.body;
  if (!customer_id || !play_id || !Array.isArray(seats) || seats.length === 0) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    // 1) check seats availability - we lock the tickets table rows for this play
    // We'll check if any of requested seats already exist
    const placeholders = seats.map(() => '?').join(',');
    const [existing] = await connection.query(
      `SELECT seat_number FROM ticket WHERE play_id = ? AND seat_number IN (${placeholders}) FOR UPDATE`,
      [play_id, ...seats]
    );
    if (existing.length > 0) {
      await connection.rollback();
      return res.status(409).json({ error: 'One or more seats already booked', seats_taken: existing.map(r => r.seat_number) });
    }

    // 2) compute total price (simple: base_price * seats.length)
    const [[playInfo]] = await connection.query('SELECT base_price FROM movie_play WHERE play_id = ?', [play_id]);
    if (!playInfo) {
      await connection.rollback();
      return res.status(404).json({ error: 'Play not found' });
    }
    const basePrice = parseFloat(playInfo.base_price) || 0;
    const totalAmount = basePrice * seats.length;

    // 3) create booking
    const [bookingResult] = await connection.query(
      'INSERT INTO booking (customer_id, play_id, status, total_amount) VALUES (?, ?, ?, ?)',
      [customer_id, play_id, 'PENDING', totalAmount]
    );
    const bookingId = bookingResult.insertId;

    // 4) create ticket rows
    const ticketValues = seats.map(s => [bookingId, play_id, s, basePrice]);
    await connection.query(
      'INSERT INTO ticket (booking_id, play_id, seat_number, price) VALUES ?',
      [ticketValues]
    );

    // 5) create payment stub
    const [paymentResult] = await connection.query(
      'INSERT INTO payment (booking_id, amount, method, status) VALUES (?, ?, ?, ?)',
      [bookingId, totalAmount, payment_method || 'CARD', 'INITIATED']
    );
    const paymentId = paymentResult.insertId;

    // --- Here you'd call your payment gateway. For demo we'll mark as PAID immediately. ---
    await connection.query('UPDATE payment SET status = ?, paid_at = NOW() WHERE payment_id = ?', ['PAID', paymentId]);

    // 6) update booking to CONFIRMED
    await connection.query('UPDATE booking SET status = ? WHERE booking_id = ?', ['CONFIRMED', bookingId]);

    await connection.commit();

    // Return booking details
    const [tickets] = await pool.query('SELECT ticket_id, seat_number, price FROM ticket WHERE booking_id = ?', [bookingId]);
    res.status(201).json({ booking_id: bookingId, payment_id: paymentId, total_amount: totalAmount, tickets });
  } catch (err) {
    console.error('Booking error:', err);
    try { await connection.rollback(); } catch (e) { console.error('rollback err', e); }
    // handle duplicate-seat race condition sent by DB unique constraint
    if (err && err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'Seat already booked (race condition). Try again.' });
    }
    res.status(500).json({ error: 'Booking failed' });
  } finally {
    connection.release();
  }
});

// GET /customers/:customerId/bookings
app.get('/customers/:customerId/bookings', async (req, res) => {
  const customerId = req.params.customerId;
  try {
    const [rows] = await pool.query(
      `SELECT b.booking_id, b.booking_time, b.status, b.total_amount, m.title, mp.show_time, s.screen_name, c.name AS cinema_name
       FROM booking b
       JOIN movie_play mp ON b.play_id = mp.play_id
       JOIN movie m ON mp.movie_id = m.movie_id
       JOIN screen s ON mp.screen_id = s.screen_id
       JOIN cinema c ON s.cinema_id = c.cinema_id
       WHERE b.customer_id = ?
       ORDER BY mp.show_time DESC`,
      [customerId]
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'DB error' });
  }
});

// Basic health
app.get('/health', (req, res) => res.json({ ok: true }));

app.listen(PORT, () => {
  console.log(`Cinema API server listening on port ${PORT}`);
});

