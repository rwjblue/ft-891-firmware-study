"""Negative controls for the stock request observer, with fictional scalar records."""

import unittest
from dataclasses import replace

from ft891study import splashrequest as req


class RequestTests(unittest.TestCase):
    def test_record_requires_deliberate_exit_and_both_markers(self):
        payload = req.RECORD.pack(b"SREQ", 1, 165, 0, 32, 0, 5, 0x7FFFC, b"OK")
        good = req.parse(37, payload)
        req.verify(0, 165, 257, good)
        for rc, data in ((0, payload), (37, payload[1:]), (37, payload[:-1] + b"?")):
            with self.subTest(rc=rc), self.assertRaises(ValueError):
                req.parse(rc, data)
        for changes in (
            {"initial": 0},
            {"tag": 165},
            {"stack": 0x80000},
            {"boundary": req.NO_ACTION},
            {"ready": 0xA0},
            {"clock_visits": 0},
            {"countdown": 257},
        ):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                req.verify(0, 165, 257, replace(good, **changes))

    def test_call_head_does_not_stand_in_for_the_message_caller(self):
        obs = req.Observation(req.DRAW, 165, 165, 128, 257, 0, 0x7FFFC)
        req.verify(3, 165, 257, obs)
        with self.assertRaisesRegex(ValueError, "request context"):
            req.verify(1, 165, 257, obs)
        req.verify(1, 165, 257, replace(obs, tag=1))

    def test_due_action_cannot_self_certify_as_unarmed(self):
        due = req.Observation(req.ACTION, 165, 1, 128, 0, 0, 0x7FFF8)
        req.verify(2, 165, 1, due)
        for count in (0, 2):
            with self.subTest(count=count), self.assertRaises(ValueError):
                req.verify(2, 165, count, due)
        with self.assertRaises(ValueError):
            req.verify(2, 165, 1, replace(due, tag=165))
