const express = require('express');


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

app.post('/bookings', async (req, res) => {
  const { customer_id, play_id, seats, payment_method } = req.body;
  if (!customer_id || !play_id || !Array.isArray(seats) || seats.length === 0) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const connection = await pool.getConnection();

  try { 
    await connection.beginTransaction();

    // --- all your booking logic here ---
    // e.g., check seats, create booking, tickets, payments

    // Return booking details
    const [tickets] = await pool.query(
      'SELECT ticket_id, seat_number, price FROM ticket WHERE booking_id = ?',
      [bookingId]
    );
    res.status(201).json({
      booking_id: bookingId,
      payment_id: paymentId,
      total_amount: totalAmount,
      tickets
    });

  } catch (err) { 
    console.error('Booking error:', err);
    try { 
      await connection.rollback();
    } catch (e) { 
      console.error('rollback err', e); 
    }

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