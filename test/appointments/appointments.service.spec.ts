import { ConflictException, ForbiddenException } from '@nestjs/common';
import { AppointmentsService } from '../../src/modules/appointments/appointments.service';
import { Agendamento } from '../../src/modules/appointments/entities/agendamento.entity';
import { Usuario } from '../../src/modules/users/entities/usuario.entity';

type Booking = Pick<
  Agendamento,
  'id_cliente' | 'id_prestador' | 'data_hora_inicio' | 'data_hora_fim' | 'status'
>;

const request = {
  id_servico: 3,
  id_cliente: 7,
  data_hora_inicio: '2030-09-01T10:00:00Z',
  data_hora_fim: '2030-09-01T11:00:00Z',
};

const overlappingBooking = {
  status: 'CONFIRMADO',
  data_hora_inicio: new Date(request.data_hora_inicio),
  data_hora_fim: new Date(request.data_hora_fim),
};

const bookingQuery = (bookings: Booking[]) => {
  const query = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getOne: jest.fn(),
  };
  query.getOne.mockImplementation(async () => {
    expect(query.where).toHaveBeenCalledWith(
      '(agendamento.id_cliente = :userId OR agendamento.id_prestador = :userId)',
      { userId: expect.any(Number) },
    );
    expect(query.andWhere.mock.calls).toEqual([
      ['agendamento.status NOT IN (:...statuses)', { statuses: ['CANCELADO'] }],
      ['agendamento.data_hora_inicio < :end', { end: expect.any(Date) }],
      ['agendamento.data_hora_fim > :start', { start: expect.any(Date) }],
    ]);
    const [, { userId }] = query.where.mock.calls[0];
    const [, [, { end }], [, { start }]] = query.andWhere.mock.calls;

    return bookings.find(
      (booking) =>
        (booking.id_cliente === userId || booking.id_prestador === userId) &&
        booking.status !== 'CANCELADO' &&
        booking.data_hora_inicio < end &&
        booking.data_hora_fim > start,
    );
  });
  return query;
};

describe('AppointmentsService', () => {
  const repositories = () => {
    const appointments = {
      findOne: jest.fn(),
      find: jest.fn(),
      createQueryBuilder: jest.fn(),
      create: jest.fn((value) => value),
      save: jest.fn((value) => Promise.resolve(value)),
    };
    const users = {
      findOne: jest.fn().mockResolvedValue({ id_usuario: 7 }),
      createQueryBuilder: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        setLock: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([]),
      }),
    };
    const manager = {
      getRepository: (entity: typeof Usuario | typeof Agendamento) =>
        entity === Usuario ? users : appointments,
    };

    return {
      appointments: Object.assign(appointments, {
        manager: { transaction: jest.fn(async (_, callback) => callback(manager)) },
      }),
      reviews: { findOne: jest.fn(), create: jest.fn((value) => value), save: jest.fn() },
      users,
      profiles: { findOne: jest.fn().mockResolvedValue({ id_prestador: 12 }) },
      services: {
        findOne: jest
          .fn()
          .mockResolvedValue({ id_servico: 3, id_prestador: 12, ativo: true, duracao_padrao: 60 }),
      },
      schedules: {
        assertAppointmentInterval: jest.fn().mockResolvedValue(undefined),
      },
    };
  };

  const createService = (mocks: ReturnType<typeof repositories>) =>
    new AppointmentsService(
      mocks.appointments as any,
      mocks.reviews as any,
      mocks.users as any,
      mocks.profiles as any,
      mocks.services as any,
      mocks.schedules as any,
    );

  it('allows a client to list only their appointments', async () => {
    const mocks = repositories();
    mocks.appointments.find = jest.fn().mockResolvedValue([]);

    const service = createService(mocks);

    await service.findAllForUser(7, 'CLIENTE');
    expect(mocks.appointments.find).toHaveBeenCalledWith({
      where: { id_cliente: 7 },
      relations: { prestador: { usuario: true }, servico: true, avaliacoes: true },
      order: { data_hora_inicio: 'ASC' },
    });
  });

  it('allows a provider to list only appointments assigned to them', async () => {
    const mocks = repositories();
    mocks.appointments.find = jest.fn().mockResolvedValue([]);

    const service = createService(mocks);

    await service.findAllForUser(12, 'PRESTADOR');
    expect(mocks.appointments.find).toHaveBeenCalledWith({
      where: [{ id_prestador: 12 }, { id_cliente: 12 }],
      relations: {
        cliente: true,
        prestador: { usuario: true },
        servico: true,
        avaliacoes: true,
      },
      order: { data_hora_inicio: 'ASC' },
    });
  });

  it('rejects a provider booking their own service', async () => {
    const mocks = repositories();

    const service = createService(mocks);

    await expect(
      service.create(
        {
          id_servico: 3,
          data_hora_inicio: '2030-01-01T10:00:00Z',
          data_hora_fim: '2030-01-01T11:00:00Z',
        } as any,
        12,
        'PRESTADOR',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(mocks.appointments.save).not.toHaveBeenCalled();
  });

  it('allows a provider to book another provider service', async () => {
    const mocks = repositories();
    mocks.appointments.createQueryBuilder.mockReturnValue({
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(null),
    });

    const service = createService(mocks);

    await service.create(
      {
        id_servico: 3,
        data_hora_inicio: '2030-01-01T10:00:00Z',
        data_hora_fim: '2030-01-01T11:00:00Z',
      } as any,
      99,
      'PRESTADOR',
    );
    expect(mocks.appointments.save).toHaveBeenCalledWith(
      expect.objectContaining({ id_cliente: 99, id_prestador: 12 }),
    );
  });

  it('rejects a provider changing another provider appointment status', async () => {
    const mocks = repositories();
    mocks.appointments.findOne.mockResolvedValue({ id_agendamento: 1, id_prestador: 12 });

    const service = createService(mocks);

    await expect(
      service.updateStatus(1, { status: 'CONFIRMADO' }, 99, 'PRESTADOR'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each([
    ['PENDENTE', 'CONCLUIDO'],
    ['CONFIRMADO', 'PENDENTE'],
    ['CANCELADO', 'CONFIRMADO'],
    ['CONCLUIDO', 'CANCELADO'],
  ])('rejects the status transition %s -> %s', async (currentStatus, nextStatus) => {
    const mocks = repositories();
    mocks.appointments.findOne.mockResolvedValue({
      id_agendamento: 1,
      id_cliente: 7,
      id_prestador: 12,
      status: currentStatus,
    });
    const service = createService(mocks);

    await expect(
      service.updateStatus(
        1,
        {
          status: nextStatus,
          ...(nextStatus === 'CANCELADO' ? { motivo_cancelamento: 'Imprevisto' } : {}),
        },
        12,
        'PRESTADOR',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(mocks.appointments.save).not.toHaveBeenCalled();
  });

  it('allows the provider to confirm a pending appointment and complete a confirmed one', async () => {
    const mocks = repositories();
    const booking = {
      id_agendamento: 1,
      id_cliente: 7,
      id_prestador: 12,
      status: 'PENDENTE',
      data_hora_fim: new Date('2020-01-01T12:00:00.000Z'),
    };
    mocks.appointments.findOne.mockResolvedValue(booking);
    const service = createService(mocks);

    await service.updateStatus(1, { status: 'CONFIRMADO' }, 12, 'PRESTADOR');
    expect(booking.status).toBe('CONFIRMADO');

    booking.status = 'CONFIRMADO';
    await service.updateStatus(1, { status: 'CONCLUIDO' }, 12, 'PRESTADOR');
    expect(booking.status).toBe('CONCLUIDO');
  });

  it('rejects completing a confirmed appointment before it ends', async () => {
    const mocks = repositories();
    mocks.appointments.findOne.mockResolvedValue({
      id_agendamento: 1,
      id_cliente: 7,
      id_prestador: 12,
      status: 'CONFIRMADO',
      data_hora_fim: new Date(Date.now() + 60 * 60 * 1000),
    });
    const service = createService(mocks);

    await expect(service.updateStatus(1, { status: 'CONCLUIDO' }, 12, 'PRESTADOR')).rejects.toThrow(
      'O agendamento só pode ser concluído após o término do atendimento',
    );
    expect(mocks.appointments.save).not.toHaveBeenCalled();
  });

  it('rejects a client reviewing another client appointment', async () => {
    const mocks = repositories();
    mocks.appointments.findOne.mockResolvedValue({ id_agendamento: 1, id_cliente: 8 });

    const service = createService(mocks);

    await expect(
      service.createReview(1, { nota_estrelas: 5 }, 7, 'CLIENTE'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects review creation unless the appointment is completed', async () => {
    const mocks = repositories();
    mocks.appointments.findOne.mockResolvedValue({
      id_agendamento: 1,
      id_cliente: 7,
      status: 'CONFIRMADO',
    });

    const service = createService(mocks);

    await expect(service.createReview(1, { nota_estrelas: 5 }, 7, 'CLIENTE')).rejects.toThrow(
      'Só é possível avaliar agendamentos concluídos',
    );
    expect(mocks.reviews.save).not.toHaveBeenCalled();
  });

  it('allows review creation for a completed appointment', async () => {
    const mocks = repositories();
    mocks.appointments.findOne.mockResolvedValue({
      id_agendamento: 1,
      id_cliente: 7,
      status: 'CONCLUIDO',
    });
    mocks.reviews.save.mockImplementation(async (review) => review);

    const service = createService(mocks);

    await expect(service.createReview(1, { nota_estrelas: 5 }, 7, 'CLIENTE')).resolves.toEqual({
      nota_estrelas: 5,
      id_agendamento: 1,
      avaliador_tipo: 'CLIENTE',
    });
  });

  it('allows the assigned provider to review the client after completion', async () => {
    const mocks = repositories();
    mocks.appointments.findOne.mockResolvedValue({
      id_agendamento: 1,
      id_cliente: 7,
      id_prestador: 12,
      status: 'CONCLUIDO',
    });
    mocks.reviews.save.mockImplementation(async (review) => review);

    const service = createService(mocks);

    await expect(service.createReview(1, { nota_estrelas: 4 }, 12, 'PRESTADOR')).resolves.toEqual({
      nota_estrelas: 4,
      id_agendamento: 1,
      avaliador_tipo: 'PRESTADOR',
    });
  });

  it('allows a professional who booked another provider to cancel their own appointment with a reason', async () => {
    const mocks = repositories();
    const booking = {
      id_agendamento: 1,
      id_cliente: 12,
      id_prestador: 8,
      status: 'PENDENTE',
    };
    mocks.appointments.findOne.mockResolvedValue(booking);

    const service = createService(mocks);

    await service.updateStatus(
      1,
      { status: 'CANCELADO', motivo_cancelamento: 'Imprevisto pessoal' },
      12,
      'PRESTADOR',
    );
    expect(booking).toMatchObject({
      status: 'CANCELADO',
      motivo_cancelamento: 'Imprevisto pessoal',
      cancelado_por: 'PRESTADOR',
    });
  });

  it('requires a non-empty reason when cancelling an appointment', async () => {
    const mocks = repositories();
    mocks.appointments.findOne.mockResolvedValue({
      id_agendamento: 1,
      id_cliente: 7,
      id_prestador: 12,
      status: 'PENDENTE',
    });

    const service = createService(mocks);

    await expect(
      service.updateStatus(1, { status: 'CANCELADO', motivo_cancelamento: '  ' }, 7, 'CLIENTE'),
    ).rejects.toThrow('Informe o motivo do cancelamento');
  });

  it('automatically cancels pending appointments whose start date has passed', async () => {
    const mocks = repositories();
    const queryBuilder = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 2 }),
    };
    mocks.appointments.createQueryBuilder.mockReturnValue(queryBuilder);

    const service = createService(mocks);

    await service.cancelExpiredPendingAppointments();
    expect(queryBuilder.set).toHaveBeenCalledWith({
      status: 'CANCELADO',
      motivo_cancelamento: 'Agendamento pendente vencido automaticamente.',
      cancelado_por: 'SISTEMA',
    });
    expect(queryBuilder.where).toHaveBeenCalledWith('"status" = :status', { status: 'PENDENTE' });
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      '"data_hora_inicio" < :now',
      expect.objectContaining({ now: expect.any(Date) }),
    );
  });

  it('rejects an overlapping appointment', async () => {
    const mocks = repositories();
    const queryBuilder = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue({ id_agendamento: 2 }),
    };
    mocks.appointments.createQueryBuilder.mockReturnValue(queryBuilder);

    const service = createService(mocks);

    await expect(
      service.create(
        {
          id_servico: 3,
          data_hora_inicio: '2030-09-01T10:00:00Z',
          data_hora_fim: '2030-09-01T11:00:00Z',
        } as any,
        7,
        'CLIENTE',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it.each([
    {
      scenario: 'a provider tries to book a service during an appointment they are providing',
      booking: { id_cliente: 5, id_prestador: 7 },
      message: 'Você já possui um agendamento nesse horário',
    },
    {
      scenario: 'a provider receives a booking during a service they booked as a client',
      booking: { id_cliente: 12, id_prestador: 5 },
      message: 'Prestador não disponível nesse horário',
    },
  ])('rejects when $scenario', async ({ booking, message }) => {
    const mocks = repositories();
    mocks.appointments.createQueryBuilder.mockImplementation(() =>
      bookingQuery([{ ...overlappingBooking, ...booking }]),
    );

    await expect(createService(mocks).create(request, 7, 'PRESTADOR')).rejects.toMatchObject({
      status: 409,
      message,
    });
    expect(mocks.appointments.save).not.toHaveBeenCalled();
  });

  it.each([
    {
      scenario: 'ends when the new booking begins',
      fields: {
        data_hora_inicio: new Date('2030-09-01T09:00:00Z'),
        data_hora_fim: new Date(request.data_hora_inicio),
      },
    },
    {
      scenario: 'begins when the new booking ends',
      fields: {
        data_hora_inicio: new Date(request.data_hora_fim),
        data_hora_fim: new Date('2030-09-01T12:00:00Z'),
      },
    },
    { scenario: 'is cancelled', fields: { status: 'CANCELADO' } },
  ])('allows a booking when a commitment in the other role $scenario', async ({ fields }) => {
    const mocks = repositories();
    const booking = { ...overlappingBooking, id_cliente: 12, id_prestador: 7, ...fields };
    mocks.appointments.createQueryBuilder.mockImplementation(() => bookingQuery([booking]));

    await expect(createService(mocks).create(request, 7, 'PRESTADOR')).resolves.toMatchObject({
      id_cliente: 7,
      id_prestador: 12,
    });
  });

  it('commits only one of two concurrent bookings sharing a user in opposite roles', async () => {
    const mocks = repositories();
    const committed: Booking[] = [];
    const locks = new Map<number, Promise<void>>();
    const lockQueries = jest.fn();
    const appointments = mocks.appointments;
    appointments.manager.transaction.mockImplementation(async (isolation, callback) => {
      expect(isolation).toBe('READ COMMITTED');
      const pending: Booking[] = [];
      let releaseLocks!: () => void;
      const transactionDone = new Promise<void>((resolve) => {
        releaseLocks = resolve;
      });
      const userQuery = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        setLock: jest.fn().mockReturnThis(),
        getMany: jest.fn(),
      };
      userQuery.getMany.mockImplementation(async () => {
        const [, { participantIds }] = userQuery.where.mock.calls[0];
        expect(userQuery.orderBy).toHaveBeenCalledWith('usuario.id_usuario', 'ASC');
        expect(userQuery.setLock).toHaveBeenCalledWith('for_no_key_update');
        lockQueries(participantIds);
        for (const id of [...participantIds].sort((a, b) => a - b)) {
          const previous = locks.get(id);
          locks.set(id, transactionDone);
          await previous;
        }
        return participantIds.map((id_usuario: number) => ({ id_usuario }));
      });

      try {
        const result = await callback({
          getRepository: (entity: typeof Usuario | typeof Agendamento) =>
            entity === Usuario
              ? { createQueryBuilder: () => userQuery }
              : {
                  ...appointments,
                  createQueryBuilder: () => bookingQuery(committed),
                  save: async (booking: Booking) => {
                    pending.push({ ...booking, status: 'PENDENTE' });
                    return booking;
                  },
                },
        });
        committed.push(...pending);
        return result;
      } finally {
        releaseLocks();
      }
    });
    mocks.services.findOne.mockImplementation(async ({ where: { id_servico } }) => ({
      id_servico,
      id_prestador: id_servico === 3 ? 12 : 7,
      ativo: true,
      duracao_padrao: 60,
    }));

    const results = await Promise.allSettled([
      createService(mocks).create(request, 7, 'PRESTADOR'),
      createService(mocks).create({ ...request, id_servico: 4, id_cliente: 19 }, 19, 'CLIENTE'),
    ]);

    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(results).toContainEqual({
      status: 'rejected',
      reason: expect.objectContaining({ status: 409 }),
    });
    expect(committed).toHaveLength(1);
    expect(lockQueries).toHaveBeenCalledTimes(2);
    expect(lockQueries).toHaveBeenCalledWith([7, 12]);
    expect(lockQueries).toHaveBeenCalledWith([19, 7]);
    expect(appointments.createQueryBuilder).not.toHaveBeenCalled();
    expect(appointments.save).not.toHaveBeenCalled();
  });

  it('derives the provider from the selected service', async () => {
    const mocks = repositories();
    const queryBuilder = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(null),
    };
    mocks.appointments.createQueryBuilder.mockReturnValue(queryBuilder);

    const service = createService(mocks);

    await service.create(
      {
        id_servico: 3,
        id_prestador: 99,
        data_hora_inicio: '2030-09-01T10:00:00Z',
        data_hora_fim: '2030-09-01T11:00:00Z',
      } as any,
      7,
      'CLIENTE',
    );
    expect(mocks.schedules.assertAppointmentInterval).toHaveBeenCalledWith(
      12,
      new Date('2030-09-01T10:00:00Z'),
      new Date('2030-09-01T11:00:00Z'),
      60,
      expect.objectContaining({ getRepository: expect.any(Function) }),
    );
    expect(mocks.appointments.create).toHaveBeenCalledWith({
      id_cliente: 7,
      id_prestador: 12,
      id_servico: 3,
      data_hora_inicio: new Date('2030-09-01T10:00:00Z'),
      data_hora_fim: new Date('2030-09-01T11:00:00Z'),
    });
  });

  it('returns a conflict when the database exclusion constraint rejects a concurrent booking', async () => {
    const mocks = repositories();
    mocks.appointments.createQueryBuilder.mockReturnValue({
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(null),
    });
    mocks.appointments.save.mockRejectedValue({ driverError: { code: '23P01' } });

    const service = createService(mocks);

    await expect(
      service.create(
        {
          id_servico: 3,
          data_hora_inicio: '2030-09-01T10:00:00Z',
          data_hora_fim: '2030-09-01T11:00:00Z',
        } as any,
        7,
        'CLIENTE',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects a booking that overlaps another appointment of the same client', async () => {
    const mocks = repositories();
    const getOne = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id_agendamento: 5 });
    mocks.appointments.createQueryBuilder.mockReturnValue({
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne,
    });

    const service = createService(mocks);

    await expect(
      service.create(
        {
          id_servico: 3,
          data_hora_inicio: '2030-09-01T10:00:00Z',
          data_hora_fim: '2030-09-01T11:00:00Z',
        } as any,
        7,
        'CLIENTE',
      ),
    ).rejects.toThrow('Você já possui um agendamento nesse horário');
    expect(mocks.appointments.save).not.toHaveBeenCalled();
  });

  it('maps the client exclusion constraint to a client-specific conflict', async () => {
    const mocks = repositories();
    mocks.appointments.createQueryBuilder.mockReturnValue({
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(null),
    });
    mocks.appointments.save.mockRejectedValue({
      driverError: { code: '23P01', constraint: 'EX_agendamento_cliente_sem_sobreposicao' },
    });

    const service = createService(mocks);

    await expect(
      service.create(
        {
          id_servico: 3,
          data_hora_inicio: '2030-09-01T10:00:00Z',
          data_hora_fim: '2030-09-01T11:00:00Z',
        } as any,
        7,
        'CLIENTE',
      ),
    ).rejects.toThrow('Você já possui um agendamento nesse horário');
  });

  it('returns a conflict when reactivating a cancelled appointment overlaps another', async () => {
    const mocks = repositories();
    mocks.appointments.findOne.mockResolvedValue({ id_agendamento: 1, id_prestador: 12 });
    mocks.appointments.save.mockRejectedValue({ driverError: { code: '23P01' } });

    const service = createService(mocks);

    await expect(
      service.updateStatus(1, { status: 'CONFIRMADO' }, 12, 'PRESTADOR'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('returns a conflict if a related provider or service disappears during booking', async () => {
    const mocks = repositories();
    const queryBuilder = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(null),
    };
    mocks.appointments.createQueryBuilder.mockReturnValue(queryBuilder);
    mocks.appointments.save.mockRejectedValue({ driverError: { code: '23503' } });

    const service = createService(mocks);

    await expect(
      service.create(
        {
          id_servico: 3,
          data_hora_inicio: '2030-09-01T10:00:00Z',
          data_hora_fim: '2030-09-01T11:00:00Z',
        } as any,
        7,
        'CLIENTE',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
